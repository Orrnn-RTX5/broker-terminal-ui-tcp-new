import { clearCachedAccountSessions } from './accountSessionCache';
/**
 * Shared Broker + Session Inputs (Section 1 of WebSocket Flow)
 *
 * Single source of truth for the runtime values every WebSocket connection needs:
 *   brokerServerUrl, accessToken, accountLogin, quoteSymbols, chartSymbol + timeframe
 *
 * Flow:
 *   1. User chooses broker on login  → brokerId, serverUrl
 *   2. Persist broker session        → stored in Zustand + secure storage
 *   3. Login returns tokens           → accessToken, refreshToken
 *   4. Build WS origins              → Broker HTTP origin → WSS
 *   5. Runtime inputs are ready       → Screens/services consume them
 *
 * Dynamic values come from API, config, or user state — never hardcoded.
 */

// ─── Session Change Event Bus ────────────────────────────────────────────────

import {
  getBackendTarget,
  getPublicWsTarget,
  getRuntimeConfiguredBrokerId,
  getRuntimeBrokerConfiguration,
  isDesktopBackendTarget,
  normalizeBrokerInfoForTarget,
} from '../config/backendTarget.js';
import { isCleartextDowngradeAllowedHost } from '../config/urlSecurity';
import { isLocalViteDevServer as isLocalViteDevServerEnv } from '../config/localDevProxy';
import { readStoredActiveAccountLogin, WEB_TERMINAL_SSO_SESSION_KEY } from '../app/session/sessionIdentity';
import { brokerDisplayName, isBrokerName } from './brokerDisplayName';
import { normalizeBrokerThemeColor } from './brokerThemeColor';
import {
  CONFIGURED_WEB_SESSION_KEY, checkWebCredentialDeployment, createWebCredentialDeployment, normalizeConfiguredHttpBase,
} from './webCredentialDeployment';

export type SessionChangeReason =
  | 'token_rotation'
  | 'login'
  | 'logout'
  | 'broker_url_change'
  | 'account_change';

type SessionChangeCallback = (reason: SessionChangeReason) => void;

const sessionChangeListeners = new Set<SessionChangeCallback>();
let activeSessionAbortController = new AbortController();

export function getActiveSessionAbortSignal(): AbortSignal {
  return activeSessionAbortController.signal;
}

export function abortActiveSessionRequests(reason = 'session_ended'): void {
  const previous = activeSessionAbortController;
  activeSessionAbortController = new AbortController();
  if (!previous.signal.aborted) {
    previous.abort(new DOMException(`Session request aborted: ${reason}`, 'AbortError'));
  }
}

const emitAuthTokenUpdated = (): void => {
  invalidateBrokerSessionHotCache();
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event('auth:token-updated'));
};

// ─── O(1) In-Memory Hot Auth & Session Scope Cache ───────────────────────────
// Eliminates 5-7 synchronous `localStorage.getItem` syscalls, `new URL(server)`
// parsing, and `.join('|')` allocations on every sub-millisecond order click.

const COMMITTED_SESSION_SCOPE_STORAGE_KEY = 'rtx_committed_broker_account_scope_v1';
const NATIVE_CREDENTIAL_TARGET_KEY = 'rtx_native_credential_target_v1';
const IS_VITEST_ENV = import.meta.env?.MODE === 'test';

const ROUTING_STORAGE_KEYS = new Set(['broker_id', 'rtx_broker_id', 'server_url', 'backend_url',
  'market_api_url', 'rtx_broker_server', 'ws_url', 'feed_url', 'api_base_url', 'account_login']);

const HOT_CACHE_WATCHED_STORAGE_KEYS = new Set<string>([
  'auth_token',
  'refresh_token',
  'token_expires_at',
  'broker_id',
  'rtx_broker_id',
  'server_url',
  'backend_url',
  'market_api_url',
  'rtx_broker_server',
  CONFIGURED_WEB_SESSION_KEY,
  COMMITTED_SESSION_SCOPE_STORAGE_KEY,
  NATIVE_CREDENTIAL_TARGET_KEY,
]);

const notifyRoutingChanged = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('rtx5:broker-routing-changed'));
};

const isLoopbackRelayHostname = (hostname: string): boolean => {
  const normalized = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1' || normalized.endsWith('.localhost');
};

export const isLocalDevNativeRelayOrigin = (
  serverUrl: string,
  configuredApiHost: string,
  allowLocalViteDevBridge = isLocalViteDevServerEnv(),
): boolean => {
  if (!allowLocalViteDevBridge || !serverUrl || !configuredApiHost) return false;
  try {
    const candidate = new URL(serverUrl);
    const configured = new URL(configuredApiHost);
    return candidate.protocol === 'http:'
      && configured.protocol === 'http:'
      && isLoopbackRelayHostname(candidate.hostname)
      && isLoopbackRelayHostname(configured.hostname)
      && (candidate.port || '80') === (configured.port || '80')
      && (candidate.pathname === '/' || candidate.pathname === '')
      && !candidate.search
      && !candidate.hash;
  } catch {
    return false;
  }
};

const normalizeBrokerIdKey = (value: unknown): string => String(value ?? '').trim().toLowerCase();

const readNativeCredentialTarget = (): {
  brokerId: string;
  tcpAddr: string;
  generation: string;
  configuredApiHost: string;
} | null => {
  if (typeof window === 'undefined') return null;
  const runtime = window as Window & {
    __RTX5_RUNTIME_CONFIG__?: Record<string, unknown>;
    __RTX_RUNTIME_CONFIG__?: Record<string, unknown>;
  };
  const config = runtime.__RTX5_RUNTIME_CONFIG__ || runtime.__RTX_RUNTIME_CONFIG__;
  const brokerId = String(config?.BROKER_ID ?? '').trim();
  const tcpAddr = String(config?.TCP_SERVER_ADDR ?? '').trim();
  const generation = String(config?.TCP_ROUTE_GENERATION ?? '').trim();
  const configuredApiHost = String(config?.API_HOST ?? config?.API_URL ?? config?.BACKEND_URL ?? '').trim();
  return tcpAddr ? { brokerId, tcpAddr, generation, configuredApiHost } : null;
};

const matchesNativeCredentialOrigin = (
  serverUrl: string,
  native: { configuredApiHost: string },
): boolean => (
  serverUrl === window.location.origin
  || isLocalDevNativeRelayOrigin(serverUrl, native.configuredApiHost)
);

const invalidateInteractiveLogin = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('rtx5:login-owner-changed'));
};

let hotAuthCacheValid = false;
let hotCachedCredentialsBound = false;
let hotCachedAccessToken: string | null = null;
let hotCachedRefreshToken: string | null = null;
let legacyCommittedScopeStorageChecked = false;

const canUseHotAuthCache = (): boolean => {
  if (typeof window === 'undefined') return false;
  if (!IS_VITEST_ENV) return true;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.__RTX5_RUNTIME_CONFIG__);
};

export const invalidateBrokerSessionHotCache = (recheckLegacyScopeKey = false): void => {
  hotAuthCacheValid = false;
  hotCachedCredentialsBound = false;
  hotCachedAccessToken = null;
  hotCachedRefreshToken = null;
  if (recheckLegacyScopeKey) {
    legacyCommittedScopeStorageChecked = false;
  }
};

const STORAGE_PROTOTYPE_HOOKED_SYMBOL = Symbol.for('rtx5.brokerSession.storageHooked');

const installStorageMutationHooks = (): void => {
  if (typeof window === 'undefined' || typeof Storage === 'undefined' || !Storage.prototype) return;
  const proto = Storage.prototype as Storage & { [STORAGE_PROTOTYPE_HOOKED_SYMBOL]?: boolean };
  if (proto[STORAGE_PROTOTYPE_HOOKED_SYMBOL]) return;

  try {
    const origSetItem = proto.setItem;
    const origRemoveItem = proto.removeItem;
    const origClear = proto.clear;

    if (typeof origSetItem === 'function') {
      proto.setItem = function patchedSetItem(this: Storage, key: string, value: string): void {
        const normalizedKey = String(key);
        if (HOT_CACHE_WATCHED_STORAGE_KEYS.has(normalizedKey)) {
          invalidateBrokerSessionHotCache(normalizedKey === COMMITTED_SESSION_SCOPE_STORAGE_KEY);
        }
        origSetItem.call(this, key, value);
        if (HOT_CACHE_WATCHED_STORAGE_KEYS.has(normalizedKey) || ROUTING_STORAGE_KEYS.has(normalizedKey)) notifyRoutingChanged();
      };
    }

    if (typeof origRemoveItem === 'function') {
      proto.removeItem = function patchedRemoveItem(this: Storage, key: string): void {
        const normalizedKey = String(key);
        if (HOT_CACHE_WATCHED_STORAGE_KEYS.has(normalizedKey)) {
          invalidateBrokerSessionHotCache(normalizedKey === COMMITTED_SESSION_SCOPE_STORAGE_KEY);
        }
        origRemoveItem.call(this, key);
        if (HOT_CACHE_WATCHED_STORAGE_KEYS.has(normalizedKey) || ROUTING_STORAGE_KEYS.has(normalizedKey)) notifyRoutingChanged();
      };
    }

    if (typeof origClear === 'function') {
      proto.clear = function patchedClear(this: Storage): void {
        invalidateBrokerSessionHotCache(true);
        origClear.call(this);
        notifyRoutingChanged();
      };
    }

    Object.defineProperty(proto, STORAGE_PROTOTYPE_HOOKED_SYMBOL, {
      value: true,
      configurable: true,
      enumerable: false,
      writable: false,
    });
  } catch {
    // Non-extensible Storage prototype in restricted environments; explicit helpers & window listeners still invalidate.
  }

  window.addEventListener('storage', (event: StorageEvent) => {
    if (!event.key || HOT_CACHE_WATCHED_STORAGE_KEYS.has(event.key)) {
      invalidateBrokerSessionHotCache(!event.key || event.key === COMMITTED_SESSION_SCOPE_STORAGE_KEY);
    }
    if (!event.key || HOT_CACHE_WATCHED_STORAGE_KEYS.has(event.key) || ROUTING_STORAGE_KEYS.has(event.key)) notifyRoutingChanged();
    if (!event.key || ROUTING_STORAGE_KEYS.has(event.key) || event.key === 'auth_token') invalidateInteractiveLogin();
  });
  window.addEventListener('auth:token-updated', () => {
    invalidateBrokerSessionHotCache();
  });
  window.addEventListener('rtx5:native-route-acknowledged', () => {
    invalidateBrokerSessionHotCache();
  });
  window.addEventListener('rtx5:broker-routing-changed', () => {
    invalidateBrokerSessionHotCache();
  });
};

installStorageMutationHooks();

const getBrowserStorage = (kind: 'localStorage' | 'sessionStorage'): Storage | null => {
  if (typeof window === 'undefined') return null;

  try {
    const storage = window[kind];
    return storage && typeof storage.getItem === 'function' ? storage : null;
  } catch {
    return null;
  }
};

const getLocalStorageItem = (key: string): string | null => getBrowserStorage('localStorage')?.getItem(key) ?? null;
const setLocalStorageItem = (key: string, value: string): void => {
  if (HOT_CACHE_WATCHED_STORAGE_KEYS.has(key)) {
    invalidateBrokerSessionHotCache(key === COMMITTED_SESSION_SCOPE_STORAGE_KEY);
  }
  getBrowserStorage('localStorage')?.setItem(key, value);
};
const removeLocalStorageItem = (key: string): void => {
  if (HOT_CACHE_WATCHED_STORAGE_KEYS.has(key)) {
    invalidateBrokerSessionHotCache(key === COMMITTED_SESSION_SCOPE_STORAGE_KEY);
  }
  getBrowserStorage('localStorage')?.removeItem(key);
};
const getSessionStorageItem = (key: string): string | null => getBrowserStorage('sessionStorage')?.getItem(key) ?? null;
const removeSessionStorageItem = (key: string): void => {
  if (HOT_CACHE_WATCHED_STORAGE_KEYS.has(key)) {
    invalidateBrokerSessionHotCache(key === COMMITTED_SESSION_SCOPE_STORAGE_KEY);
  }
  getBrowserStorage('sessionStorage')?.removeItem(key);
};

export interface CommittedBrokerAccountSessionScope {
  authenticated: boolean;
  accountId: string | null;
  brokerId: string;
  serverUrl: string;
}

interface CommitBrokerAccountSessionScopeInput {
  authenticated: boolean;
  accountId?: string | number | null;
  brokerId?: string | null;
  serverUrl?: string | null;
}

type CommittedSessionScopeCallback = (scope: CommittedBrokerAccountSessionScope) => void;
type CommittedBrokerMarketCallback = () => void;

interface MarketBrokerIdentity {
  brokerId: string;
  serverUrl: string;
  tcpAddr: string;
}

const computeCommittedScopeKey = (scope: CommittedBrokerAccountSessionScope): string =>
  `${scope.authenticated ? 'authenticated' : 'anonymous'}|${scope.accountId || ''}|${scope.brokerId}|${scope.serverUrl}`;

const formatMarketBrokerIdentityKey = (identity: MarketBrokerIdentity): string => {
  if (!identity.brokerId && !identity.serverUrl && !identity.tcpAddr) return '';
  return `${identity.brokerId}|${identity.serverUrl}${identity.tcpAddr ? `|${identity.tcpAddr}` : ''}`;
};

const areSameBrokerMarketIdentities = (
  previous: MarketBrokerIdentity | null | undefined,
  next: MarketBrokerIdentity | null | undefined,
): boolean => {
  if (!previous || !next) return false;
  if (previous.tcpAddr && next.tcpAddr && previous.tcpAddr !== next.tcpAddr) return false;
  if (previous.brokerId && next.brokerId && previous.brokerId !== next.brokerId) return false;
  if (previous.serverUrl && next.serverUrl && previous.serverUrl !== next.serverUrl) return false;
  return Boolean(
    (previous.brokerId && previous.brokerId === next.brokerId)
    || (previous.serverUrl && previous.serverUrl === next.serverUrl),
  );
};

const committedSessionScopeListeners = new Set<CommittedSessionScopeCallback>();
const committedBrokerMarketListeners = new Set<CommittedBrokerMarketCallback>();
let committedBrokerAccountSessionScope: CommittedBrokerAccountSessionScope = Object.freeze({
  authenticated: false,
  accountId: null,
  brokerId: '',
  serverUrl: '',
});
let committedBrokerAccountSessionScopeKey: string = computeCommittedScopeKey(committedBrokerAccountSessionScope);
let committedBrokerAccountSessionGeneration = 0;
let committedBrokerMarketIdentity: MarketBrokerIdentity | null = null;
let committedBrokerMarketScopeKey = '';
let committedBrokerMarketRevision = 0;
let pendingDiscoveryBrokerChanged = false;
let lastCommitPreservedBrokerMarket = false;

const notifyCommittedBrokerMarketListeners = (): void => {
  committedBrokerMarketListeners.forEach((listener) => {
    try { listener(); } catch (error) { console.error('[BrokerSession] broker market listener error:', error); }
  });
};

export const getCommittedBrokerAccountSessionGeneration = (): number => committedBrokerAccountSessionGeneration;

const normalizeCommittedScopeText = (value: unknown): string =>
  String(value ?? '').trim();

const normalizeCommittedServerUrl = (value: unknown): string => {
  const raw = String(value ?? '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return raw;
  }
};

const readCurrentBrokerId = (): string => normalizeCommittedScopeText(
  getLocalStorageItem('broker_id')
  || getLocalStorageItem('rtx_broker_id')
  || (!isDesktopBackendTarget() ? getRuntimeConfiguredBrokerId() : '')
  || '',
);

export const createCommittedBrokerAccountSessionScope = (
  input: CommitBrokerAccountSessionScopeInput,
): CommittedBrokerAccountSessionScope => {
  const authenticated = Boolean(input.authenticated);
  const accountId = authenticated ? String(input.accountId ?? '').trim() || null : null;
  return Object.freeze({
    authenticated,
    accountId,
    brokerId: normalizeCommittedScopeText(input.brokerId ?? readCurrentBrokerId()),
    serverUrl: normalizeCommittedServerUrl(input.serverUrl ?? getServerUrl()),
  });
};

const readEffectiveMarketBrokerIdentity = (
  scope?: Pick<CommittedBrokerAccountSessionScope, 'brokerId' | 'serverUrl'>,
): MarketBrokerIdentity => {
  const native = isDesktopBackendTarget() ? readNativeCredentialTarget() : null;
  const rawBrokerId = scope?.brokerId
    || readCurrentBrokerId()
    || native?.brokerId
    || getRuntimeConfiguredBrokerId()
    || '';
  const rawServerUrl = scope?.serverUrl
    || getServerUrl()
    || normalizeCommittedServerUrl(native?.configuredApiHost || getBackendTarget())
    || '';
  return {
    brokerId: normalizeBrokerIdKey(rawBrokerId),
    serverUrl: normalizeCommittedServerUrl(rawServerUrl),
    tcpAddr: normalizeCommittedScopeText(native?.tcpAddr),
  };
};

const ensureInitializedBrokerMarketIdentity = (): MarketBrokerIdentity | null => {
  if (committedBrokerMarketIdentity) return committedBrokerMarketIdentity;
  const scope = getCommittedBrokerAccountSessionScope();
  const resolved = readEffectiveMarketBrokerIdentity(scope);
  const formatted = formatMarketBrokerIdentityKey(resolved);
  if (!formatted) return null;
  committedBrokerMarketIdentity = resolved;
  committedBrokerMarketScopeKey = `market:${committedBrokerMarketRevision}:${formatted}`;
  return committedBrokerMarketIdentity;
};

export const getCommittedBrokerAccountSessionScope = (): CommittedBrokerAccountSessionScope => {
  if (typeof window !== 'undefined' && (!legacyCommittedScopeStorageChecked || IS_VITEST_ENV)) {
    legacyCommittedScopeStorageChecked = true;
    if (getLocalStorageItem(COMMITTED_SESSION_SCOPE_STORAGE_KEY) !== null) {
      // Legacy F17c snapshots may claim an authenticated account before the
      // restored token/session is validated. Broker discovery metadata has its
      // own storage, so this ownership snapshot is intentionally runtime-only.
      removeLocalStorageItem(COMMITTED_SESSION_SCOPE_STORAGE_KEY);
      legacyCommittedScopeStorageChecked = true;
    }
  }
  if (!committedBrokerAccountSessionScope.authenticated && !committedBrokerAccountSessionScope.brokerId) {
    const brokerId = readCurrentBrokerId();
    const serverUrl = normalizeCommittedServerUrl(getServerUrl());
    if (brokerId || serverUrl) {
      const initial = Object.freeze({ authenticated: false, accountId: null, brokerId, serverUrl });
      committedBrokerAccountSessionScope = initial;
      committedBrokerAccountSessionScopeKey = computeCommittedScopeKey(initial);
    }
  }
  return committedBrokerAccountSessionScope;
};

export const getCommittedBrokerAccountSessionScopeKey = (
  scope: CommittedBrokerAccountSessionScope = committedBrokerAccountSessionScope,
): string => (
  scope === committedBrokerAccountSessionScope
    ? committedBrokerAccountSessionScopeKey
    : computeCommittedScopeKey(scope)
);

/**
 * Stable broker-market scope key shared across guest, login, logout, and
 * account switches on the same broker. Changes only when switching to a
 * different broker/server or clearing the session scope.
 */
export const getCommittedBrokerMarketScopeKey = (): string => {
  ensureInitializedBrokerMarketIdentity();
  return committedBrokerMarketScopeKey;
};

export const onCommittedBrokerMarketScopeChange = (
  callback: CommittedBrokerMarketCallback,
): (() => void) => {
  committedBrokerMarketListeners.add(callback);
  return () => { committedBrokerMarketListeners.delete(callback); };
};

/**
 * True when the active session transition keeps the same broker market source
 * (same broker ID, server URL, and native TCP target), so public market quotes,
 * Market Watch rows, and chart candles stay continuous without reloading.
 */
export const isSameBrokerMarketSessionChange = (reason: SessionChangeReason): boolean => {
  if (reason === 'token_rotation') return true;
  if (reason === 'broker_url_change') return false;
  if (pendingDiscoveryBrokerChanged) return false;
  if (!lastCommitPreservedBrokerMarket || !committedBrokerMarketIdentity) return false;
  return areSameBrokerMarketIdentities(
    committedBrokerMarketIdentity,
    readEffectiveMarketBrokerIdentity(committedBrokerAccountSessionScope),
  );
};

export const commitBrokerAccountSessionScope = (
  input: CommitBrokerAccountSessionScopeInput,
): CommittedBrokerAccountSessionScope => {
  invalidateBrokerSessionHotCache();
  const previous = getCommittedBrokerAccountSessionScope();
  const previousMarket = ensureInitializedBrokerMarketIdentity();
  const next = createCommittedBrokerAccountSessionScope(input);
  const nextKey = computeCommittedScopeKey(next);
  const explicitEmptyReset = input.brokerId === '' && input.serverUrl === '' && !next.authenticated;
  const nextMarket: MarketBrokerIdentity | null = explicitEmptyReset
    ? null
    : (() => {
        const resolved = readEffectiveMarketBrokerIdentity(next);
        return formatMarketBrokerIdentityKey(resolved) ? resolved : null;
      })();
  const sameMarket = !explicitEmptyReset
    && !pendingDiscoveryBrokerChanged
    && areSameBrokerMarketIdentities(previousMarket, nextMarket);
  pendingDiscoveryBrokerChanged = false;
  lastCommitPreservedBrokerMarket = sameMarket;

  let brokerMarketChanged = false;
  if (explicitEmptyReset || !nextMarket) {
    if (committedBrokerMarketScopeKey !== '') {
      committedBrokerMarketRevision += 1;
      committedBrokerMarketScopeKey = '';
      brokerMarketChanged = true;
    }
    committedBrokerMarketIdentity = null;
  } else if (sameMarket) {
    // Merge any newly discovered non-empty brokerId/serverUrl/tcpAddr into the
    // tracked identity without changing the stable scope key so mounted charts
    // and market data keep running uninterrupted.
    committedBrokerMarketIdentity = {
      brokerId: nextMarket.brokerId || previousMarket?.brokerId || '',
      serverUrl: nextMarket.serverUrl || previousMarket?.serverUrl || '',
      tcpAddr: nextMarket.tcpAddr || previousMarket?.tcpAddr || '',
    };
    if (!committedBrokerMarketScopeKey) {
      committedBrokerMarketScopeKey = `market:${committedBrokerMarketRevision}:${formatMarketBrokerIdentityKey(committedBrokerMarketIdentity)}`;
    }
  } else {
    committedBrokerMarketIdentity = nextMarket;
    const nextFormatted = formatMarketBrokerIdentityKey(nextMarket);
    const prevKey = committedBrokerMarketScopeKey;
    if (prevKey) {
      committedBrokerMarketRevision += 1;
      brokerMarketChanged = true;
    }
    committedBrokerMarketScopeKey = `market:${committedBrokerMarketRevision}:${nextFormatted}`;
  }

  if (previous && committedBrokerAccountSessionScopeKey === nextKey) {
    if (brokerMarketChanged) notifyCommittedBrokerMarketListeners();
    return previous;
  }

  committedBrokerAccountSessionGeneration += 1;
  committedBrokerAccountSessionScope = next;
  committedBrokerAccountSessionScopeKey = nextKey;
  invalidateInteractiveLogin();
  notifyRoutingChanged();
  committedSessionScopeListeners.forEach(listener => {
    try { listener(next); } catch (error) { console.error('[BrokerSession] committed scope listener error:', error); }
  });
  if (brokerMarketChanged) notifyCommittedBrokerMarketListeners();
  return next;
};

export const onCommittedBrokerAccountSessionScopeChange = (
  callback: CommittedSessionScopeCallback,
): (() => void) => {
  committedSessionScopeListeners.add(callback);
  return () => { committedSessionScopeListeners.delete(callback); };
};

const FORCE_HTTP_ONLY = import.meta.env.VITE_FORCE_HTTP_ONLY === 'true';
const hasUrlScheme = (value: string): boolean => /^[a-z][a-z\d+.-]*:\/\//i.test(value);
const DEV_BROKER_FEED_WS_PROXY_PREFIX = '/__broker_feed_ws';
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

const isLocalDevHostname = (hostname: string): boolean => {
  const normalized = String(hostname || '').trim().toLowerCase();
  return LOCAL_DEV_HOSTS.has(normalized) || normalized.endsWith('.localhost');
};

const getRuntimePageProtocol = (): string => {
  if (typeof window === 'undefined' || !window.location?.protocol) return 'https:';
  return window.location.protocol === 'https:' ? 'https:' : 'http:';
};

const shouldForceHttpProtocol = (): boolean =>
  FORCE_HTTP_ONLY && getRuntimePageProtocol() !== 'https:';

const getRuntimeProtocol = (): string => {
  if (shouldForceHttpProtocol()) return 'http:';
  return getRuntimePageProtocol();
};

const getRuntimeWsProtocol = (): string => {
  return getRuntimeProtocol() === 'https:' ? 'wss:' : 'ws:';
};

const normalizeServerUrl = (value: string): string => {
  const trimmed = String(value || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return `${getRuntimeProtocol()}${trimmed}`;
  return hasUrlScheme(trimmed) ? trimmed : `${getRuntimeProtocol()}//${trimmed}`;
};

const normalizeBrokerServerUrl = (value: string): string => {
  const normalized = normalizeServerUrl(value);
  if (!shouldForceHttpProtocol() || !normalized) return normalized;

  try {
    const parsed = new URL(normalized);
    // Only downgrade to cleartext for loopback/RFC1918/link-local targets. A
    // public broker host must NEVER be silently stripped of TLS even under
    // FORCE_HTTP_ONLY — that would expose the bearer token + orders to MITM.
    // Mirrors the guard in config/api.ts:normalizeBrokerServerUrl.
    if (!isCleartextDowngradeAllowedHost(parsed.hostname)) {
      return normalized;
    }
    if (parsed.protocol === 'https:') {
      parsed.protocol = 'http:';
    }
    if (parsed.protocol === 'http:' && parsed.port === '443') {
      parsed.port = '';
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    // Unparseable URL: cannot safely identify the host, so never downgrade.
    return normalized;
  }
};

const normalizeWsUrl = (value: string): string => {
  const trimmed = String(value || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return `${getRuntimeWsProtocol()}${trimmed}`;
  if (/^wss?:\/\//i.test(trimmed)) return trimmed;
  if (/^https:\/\//i.test(trimmed)) return trimmed.replace(/^https:\/\//i, 'wss://');
  if (/^http:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'ws://');
  if (hasUrlScheme(trimmed)) return trimmed;
  return `${getRuntimeWsProtocol()}//${trimmed}`;
};

const isElectronRuntime = (): boolean => {
  if (typeof window === 'undefined') return false;
  return Boolean(window.electron?.window)
    || Boolean((window as Window & { electronAPI?: unknown }).electronAPI)
    || window.location?.protocol === 'file:'
    || (typeof navigator !== 'undefined' && navigator.userAgent.includes('Electron'));
};

const isLocalViteDevServer = (): boolean => {
  if (!import.meta.env.DEV || import.meta.env.MODE === 'test' || typeof window === 'undefined' || isElectronRuntime()) return false;
  const protocol = window.location?.protocol || '';
  const hostname = window.location?.hostname || '';
  // Dev-server-only opt-in (dead code in production): a remote page host such as a
  // dev tunnel must still use the same-origin Vite proxy instead of absolute loopback URLs.
  const forceDevProxy = import.meta.env.VITE_FORCE_DEV_PROXY === 'true';
  return protocol.startsWith('http') && (forceDevProxy || isLocalDevHostname(hostname));
};

const toLocalDevProxyWsUrl = (value: string): string => {
  const trimmed = String(value || '').trim();
  if (!trimmed || !isLocalViteDevServer()) return trimmed;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return trimmed;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const pathname = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${protocol}//${window.location.host}${DEV_BROKER_FEED_WS_PROXY_PREFIX}/${encodeURIComponent(parsed.origin)}${pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return trimmed;
  }
};

export interface BrokerSessionDiscoveryInput {
  access_token?: string | null;
  token?: string | null;
  broker_id?: string | null;
  feed_broker_id?: string | null;
  broker_name?: string | null;
  brokerName?: string | null;
  name?: string | null;
  display_server?: string | null;
  tcp_addr?: string | null;
  backend_url?: string | null;
  market_api_url?: string | null;
  server_url?: string | null;
  broker_server?: string | null;
  ws_url?: string | null;
  feed_url?: string | null;
  feed_ws_url?: string | null;
  feed_status_url?: string | null;
  logo_url?: string | null;
  theme_color?: string | null;
}

export function onSessionChange(cb: SessionChangeCallback): () => void {
  sessionChangeListeners.add(cb);
  return () => { sessionChangeListeners.delete(cb); };
}

export function emitSessionChange(reason: SessionChangeReason): void {
  if (reason !== 'token_rotation') abortActiveSessionRequests(reason);
  invalidateBrokerSessionHotCache();
  if (reason !== 'token_rotation') invalidateInteractiveLogin();
  if (reason === 'broker_url_change') {
    pendingDiscoveryBrokerChanged = false;
    lastCommitPreservedBrokerMarket = false;
    const nextMarket = readEffectiveMarketBrokerIdentity();
    const formatted = formatMarketBrokerIdentityKey(nextMarket);
    committedBrokerMarketIdentity = formatted ? nextMarket : null;
    committedBrokerMarketRevision += 1;
    committedBrokerMarketScopeKey = formatted ? `market:${committedBrokerMarketRevision}:${formatted}` : '';
    notifyCommittedBrokerMarketListeners();
  }
  notifyRoutingChanged();
  console.log(`[BrokerSession] Session change: ${reason}`);
  try {
    sessionChangeListeners.forEach((cb) => {
      try { cb(reason); } catch (e) { console.error('[BrokerSession] listener error:', e); }
    });
  } finally {
    if (reason !== 'token_rotation') {
      lastCommitPreservedBrokerMarket = false;
    }
  }
}

const normalizeOptionalHttpUrl = (value: string | null | undefined): string => {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  return isDesktopBackendTarget() ? normalizeBrokerServerUrl(trimmed) : normalizeServerUrl(trimmed);
};

const isUrlLikeParsedHost = (parsed: URL): boolean => {
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  return Boolean(
    host
    && (
      host.toLowerCase() === 'localhost'
      || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
      || host.includes(':')
      || host.includes('.')
      || Boolean(parsed.port)
    )
  );
};

const isUrlLikeHttpOriginValue = (value: string | null | undefined): boolean => {
  const raw = String(value || '').trim();
  if (!raw) return false;

  const normalized = normalizeServerUrl(raw);

  try {
    const parsed = new URL(normalized);
    return isUrlLikeParsedHost(parsed);
  } catch {
    return false;
  }
};

const isUrlLikeWsEndpointValue = (value: string | null | undefined): boolean => {
  const raw = String(value || '').trim();
  if (!raw) return false;

  const normalized = normalizeWsUrl(raw);

  try {
    const parsed = new URL(normalized);
    return (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') && isUrlLikeParsedHost(parsed);
  } catch {
    return false;
  }
};

const normalizeOptionalMarketHttpUrl = (value: string | null | undefined): string => {
  const trimmed = String(value || '').trim();
  if (!trimmed || !isUrlLikeHttpOriginValue(trimmed)) return '';
  return isDesktopBackendTarget() ? normalizeBrokerServerUrl(trimmed) : normalizeServerUrl(trimmed);
};

const pickFirstMarketHttpUrl = (...values: Array<string | null | undefined>): string => {
  for (const value of values) {
    const normalized = normalizeOptionalMarketHttpUrl(value);
    if (normalized) return normalized;
  }

  return '';
};

const normalizeOptionalWsUrl = (value: string | null | undefined): string => {
  const trimmed = String(value || '').trim();
  return trimmed && isUrlLikeWsEndpointValue(trimmed) ? normalizeWsUrl(trimmed) : '';
};

const forceWssForHttpsFrontend = (url: string): string => {
  if (typeof window === 'undefined' || window.location?.protocol !== 'https:') return url;
  return url.replace(/^ws:\/\//i, 'wss://');
};

const getStoredUrlByKeys = (keys: string[]): string => {
  if (typeof window === 'undefined') return '';

  for (const key of keys) {
    const value = (getLocalStorageItem(key) || '').trim();
    if (value) return value;
  }

  return '';
};

const getRuntimeConfigValue = (keys: string[]): string => {
  if (typeof window === 'undefined') return '';

  const runtimeWindow = window as Window & {
    __RTX_RUNTIME_CONFIG__?: Record<string, unknown>;
    RUNTIME_CONFIG?: Record<string, unknown>;
    __RUNTIME_CONFIG__?: Record<string, unknown>;
  };
  const configs = [
    runtimeWindow.__RTX_RUNTIME_CONFIG__,
    runtimeWindow.RUNTIME_CONFIG,
    runtimeWindow.__RUNTIME_CONFIG__,
  ];

  for (const config of configs) {
    if (!config || typeof config !== 'object') continue;
    for (const key of keys) {
      const value = String(config[key] ?? '').trim();
      if (value) return value;
    }
  }

  return '';
};

const setOrRemove = (key: string, value: string): void => {
  if (value) {
    setLocalStorageItem(key, value);
  } else {
    removeLocalStorageItem(key);
  }
};

const hasBrokerServerChanged = (nextServerUrl: string): boolean => {
  if (!nextServerUrl || typeof window === 'undefined') return false;
  const currentServerUrl = normalizeOptionalMarketHttpUrl(getLocalStorageItem('server_url'));
  return Boolean(currentServerUrl && currentServerUrl !== nextServerUrl);
};

const isPort8091Url = (value: string): boolean => {
  if (!value) return false;

  try {
    const parsed = new URL(value);
    return parsed.port === '8091';
  } catch {
    return /(^|\/\/|\])[^/?#]*:8091(?=\/|[?#]|$)/i.test(value);
  }
};

const isValidMarketOrigin = (value: string): boolean => Boolean(value && !isPort8091Url(value));

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

const isAllowedPublicBrokerHostname = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase();
  return Boolean(normalized)
    && !LOCAL_HOSTS.has(normalized)
    && !normalized.endsWith('.localhost')
    && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized)
    && !normalized.includes(':');
};

const isPublicBrokerWsUrl = (value: string): boolean => {
  const normalized = normalizeOptionalWsUrl(value);
  if (!normalized) return false;

  try {
    const parsed = new URL(normalized);
    return parsed.protocol === 'wss:' && isAllowedPublicBrokerHostname(parsed.hostname);
  } catch {
    return false;
  }
};

const getHttpOriginFromHttpUrl = (value: string | null | undefined): string => {
  const normalized = normalizeOptionalMarketHttpUrl(value);
  if (!normalized) return '';

  try {
    const parsed = new URL(normalized);
    parsed.pathname = '';
    parsed.search = '';
    parsed.hash = '';
    return normalizeOptionalHttpUrl(parsed.toString());
  } catch {
    return '';
  }
};

const getHttpOriginFromStoredHttpUrl = (value: string | null | undefined): string => {
  const raw = String(value || '').trim();
  if (!/^https?:\/\//i.test(raw)) return '';
  return getHttpOriginFromHttpUrl(raw);
};

const getHttpOriginFromWsUrl = (value: string | null | undefined): string => {
  const normalized = normalizeOptionalWsUrl(value);
  if (!normalized) return '';

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol === 'ws:') {
      parsed.protocol = 'http:';
    } else if (parsed.protocol === 'wss:') {
      parsed.protocol = 'https:';
    } else {
      return '';
    }
    parsed.pathname = '';
    parsed.search = '';
    parsed.hash = '';
    return normalizeOptionalHttpUrl(parsed.toString());
  } catch {
    return '';
  }
};

const getCurrentValidMarketOrigin = (): string => {
  if (typeof window === 'undefined') return '';

  const httpCandidates = [
    getHttpOriginFromHttpUrl(getLocalStorageItem('backend_url')),
    getHttpOriginFromHttpUrl(getLocalStorageItem('server_url')),
    getHttpOriginFromStoredHttpUrl(getLocalStorageItem('rtx_broker_server')),
  ];

  for (const candidate of httpCandidates) {
    if (isValidMarketOrigin(candidate)) return candidate;
  }

  const wsCandidates = [
    getHttpOriginFromWsUrl(getLocalStorageItem('feed_url')),
    getHttpOriginFromWsUrl(getLocalStorageItem('ws_url')),
  ];

  for (const candidate of wsCandidates) {
    if (isValidMarketOrigin(candidate)) return candidate;
  }

  return '';
};

const isSameOrUnknownBroker = (nextBrokerId: string): boolean => {
  if (typeof window === 'undefined') return true;
  const currentBrokerId = String(
    getLocalStorageItem('broker_id')
    || getLocalStorageItem('rtx_broker_id')
    || ''
  ).trim();
  if (!currentBrokerId || !nextBrokerId) return true;
  return isDesktopBackendTarget()
    ? normalizeBrokerIdKey(currentBrokerId) === normalizeBrokerIdKey(nextBrokerId)
    : currentBrokerId === nextBrokerId;
};

/** Use the exact feed identity supplied by the backend or configuration. */
const getFeedBrokerId = (): string => {
  if (typeof window === 'undefined') return '';
  if (!isDesktopBackendTarget()) {
    const config = getRuntimeBrokerConfiguration();
    return config.valid ? config.feedBrokerId || config.brokerId : '';
  }
  const storedFeedId = String(getLocalStorageItem('feed_broker_id') || '').trim();
  if (storedFeedId) return storedFeedId;
  const selectedBrokerId = String(getLocalStorageItem('broker_id') || getLocalStorageItem('rtx_broker_id') || '').trim();
  const configuration = getRuntimeBrokerConfiguration();
  if (selectedBrokerId && selectedBrokerId !== configuration.brokerId) return selectedBrokerId;
  return configuration.feedBrokerId || selectedBrokerId || configuration.brokerId;
};

const shouldKeepCurrentMarketOrigin = (
  nextUrl: string,
  hasToken: boolean,
  hasExplicitValidMarketUrl: boolean,
  currentMarketOrigin: string,
  sameBroker: boolean
): boolean =>
  Boolean(
    hasToken
    && sameBroker
    && currentMarketOrigin
    && !hasExplicitValidMarketUrl
    && nextUrl
    && isPort8091Url(nextUrl)
  );

const pickPersistedMarketOrigin = (
  nextUrl: string,
  hasToken: boolean,
  hasExplicitValidMarketUrl: boolean,
  currentMarketOrigin: string,
  sameBroker: boolean
): string => {
  if (shouldKeepCurrentMarketOrigin(nextUrl, hasToken, hasExplicitValidMarketUrl, currentMarketOrigin, sameBroker)) {
    return currentMarketOrigin;
  }

  return nextUrl;
};

const pickPersistedFeedUrl = (
  nextFeedUrl: string,
  nextWsUrl: string,
  hasToken: boolean,
  canRetainCurrentFeed: boolean,
): string => {
  if (typeof window === 'undefined') return nextFeedUrl;

  const currentFeedUrl = normalizeOptionalWsUrl(getLocalStorageItem('feed_url'));
  const hasValidDiscoveryFeed = Boolean(currentFeedUrl && !isPort8091Url(currentFeedUrl));
  const nextLooksLikeBadLoginFeed = Boolean(
    (nextFeedUrl && isPort8091Url(nextFeedUrl))
    || (!nextFeedUrl && nextWsUrl && isPort8091Url(nextWsUrl))
  );

  // FIX: A missing feed_url may reuse discovery only inside the same broker.
  // Carrying broker A's socket into broker B mixes credentials and stale prices.
  if (canRetainCurrentFeed && hasValidDiscoveryFeed && (nextLooksLikeBadLoginFeed || (hasToken && !nextFeedUrl))) {
    return currentFeedUrl;
  }

  return nextFeedUrl;
};

const pickPersistedWsUrl = (
  nextWsUrl: string,
  hasToken: boolean,
  hasExplicitValidMarketUrl: boolean,
  currentMarketOrigin: string,
  sameBroker: boolean
): string => {
  if (!shouldKeepCurrentMarketOrigin(nextWsUrl, hasToken, hasExplicitValidMarketUrl, currentMarketOrigin, sameBroker)) {
    return nextWsUrl;
  }

  const currentWsUrl = normalizeOptionalWsUrl(getLocalStorageItem('ws_url'));
  if (isValidMarketOrigin(currentWsUrl)) {
    return normalizeWsUrlToV2(currentWsUrl);
  }

  const currentFeedUrl = normalizeOptionalWsUrl(getLocalStorageItem('feed_url'));
  if (isValidMarketOrigin(currentFeedUrl)) {
    return normalizeWsUrlToV2(currentFeedUrl);
  }

  return appendWsV2Path(httpToWss(currentMarketOrigin));
};

export function persistBrokerSessionDiscovery(
  input: BrokerSessionDiscoveryInput,
  options: { notifySessionChange?: boolean | 'routing-changes'; notifyAuthTokenUpdate?: boolean } = {},
): void {
  if (typeof window === 'undefined') return;

  if (!isDesktopBackendTarget()) {
    const config = getRuntimeBrokerConfiguration();
    if (!config.valid) throw new Error(config.errors.join(' ') || 'Broker deployment configuration is invalid.');
    const brokerId = String(input.broker_id || '').trim();
    if (brokerId && brokerId !== config.brokerId) {
      throw new Error('The broker session does not match this terminal deployment.');
    }
    // Session metadata can describe a broker, but cannot authorize new routing.
    // The configured deployment origins are the authority for browser requests.
    input = { ...input, broker_id: config.brokerId, feed_broker_id: config.feedBrokerId || config.brokerId };
  }

  const normalizedInput = normalizeBrokerInfoForTarget(input) as BrokerSessionDiscoveryInput;
  const connectionInputKeys = ['broker_id', 'backend_url', 'server_url', 'ws_url', 'feed_url', 'feed_broker_id'];
  const previousConnectionInputs = connectionInputKeys.map(key => getLocalStorageItem(key) || '');
  const token = String(normalizedInput.access_token || normalizedInput.token || '').trim();
  const brokerId = String(normalizedInput.broker_id || '').trim();
  const hasToken = Boolean(token);
  const sameBroker = isSameOrUnknownBroker(brokerId);
  const currentMarketOrigin = getCurrentValidMarketOrigin();
  const explicitMarketUrl = pickFirstMarketHttpUrl(
    ...(!isDesktopBackendTarget()
      ? [normalizedInput.backend_url, normalizedInput.market_api_url]
      : [normalizedInput.market_api_url, normalizedInput.backend_url]),
  );
  const hasExplicitValidMarketUrl = isValidMarketOrigin(explicitMarketUrl);
  const backendCandidateUrl = explicitMarketUrl;
  const serverCandidateUrl = explicitMarketUrl || pickFirstMarketHttpUrl(normalizedInput.server_url, normalizedInput.broker_server);
  const wsCandidateUrl = normalizeOptionalWsUrl(normalizedInput.ws_url);
  const backendUrl = pickPersistedMarketOrigin(backendCandidateUrl, hasToken, hasExplicitValidMarketUrl, currentMarketOrigin, sameBroker);
  const serverUrl = pickPersistedMarketOrigin(serverCandidateUrl, hasToken, hasExplicitValidMarketUrl, currentMarketOrigin, sameBroker);
  const native = hasToken && isDesktopBackendTarget() ? readNativeCredentialTarget() : null;
  if (native && (normalizeBrokerIdKey(native.brokerId) !== normalizeBrokerIdKey(brokerId) || !matchesNativeCredentialOrigin(serverUrl, native))) {
    throw new Error('The broker session does not match the acknowledged desktop route.');
  }
  const wsUrl = pickPersistedWsUrl(wsCandidateUrl, hasToken, hasExplicitValidMarketUrl, currentMarketOrigin, sameBroker);
  const brokerChanged = !sameBroker || hasBrokerServerChanged(serverUrl)
    || Boolean(native && native.generation && getLocalStorageItem(NATIVE_CREDENTIAL_TARGET_KEY) !== native.tcpAddr);
  const feedUrl = pickPersistedFeedUrl(
    normalizeOptionalWsUrl(normalizedInput.feed_url || normalizedInput.feed_ws_url),
    wsUrl,
    Boolean(token),
    !brokerChanged,
  );
  const feedStatusUrl = normalizeOptionalHttpUrl(normalizedInput.feed_status_url);
  const logoUrl = String(normalizedInput.logo_url || '').trim();
  const themeColor = normalizeBrokerThemeColor(normalizedInput.theme_color);
  if (brokerChanged) {
    pendingDiscoveryBrokerChanged = true;
    clearCachedAccountSessions();
    // Tokens and the active-session identity belong to the old broker and are cleared. The remembered
    // login (rtx_saved_username, rtx_last_login) and the saved accounts are kept, as MT5 keeps them.
    [
      'auth_token',
      'refresh_token',
      'token_expires_at',
      'api_base_url',
      'account_login',
      WEB_TERMINAL_SSO_SESSION_KEY,
      'feed_broker_id',
      'broker_name',
      'logo_url',
    ].forEach((key) => {
      removeLocalStorageItem(key);
      removeSessionStorageItem(key);
    });
  }
  if (brokerId) {
    setLocalStorageItem('broker_id', brokerId);
    setLocalStorageItem('rtx_broker_id', brokerId);
  }
  if (backendUrl) setLocalStorageItem('backend_url', backendUrl);
  if (serverUrl) {
    setLocalStorageItem('server_url', serverUrl);
    setLocalStorageItem('rtx_broker_server', serverUrl);
  }
  setOrRemove('ws_url', wsUrl);
  setOrRemove('feed_url', feedUrl);
  setOrRemove('feed_status_url', feedStatusUrl);
  if (brokerChanged) {
    // A different broker invalidates the previous feed label. `broker_id` above
    // is the fallback source for the `/ws/feed` broker_id query parameter.
    removeLocalStorageItem('feed_broker_id');
    removeSessionStorageItem('feed_broker_id');
  }
  const feedBrokerId = String(normalizedInput.feed_broker_id || '').trim();
  if (feedBrokerId) setLocalStorageItem('feed_broker_id', feedBrokerId);
  if (logoUrl) setLocalStorageItem('logo_url', logoUrl);
  setOrRemove('broker_theme_color', themeColor);

  const rawBrokerName = String(
    normalizedInput.broker_name
    || normalizedInput.brokerName
    || normalizedInput.name
    || ''
  ).trim();
  const resolvedBrokerName = isBrokerName(rawBrokerName)
    ? rawBrokerName
    : brokerDisplayName(serverUrl || backendUrl || brokerId, rawBrokerName);
  if (resolvedBrokerName && resolvedBrokerName !== 'Broker') {
    setLocalStorageItem('broker_name', resolvedBrokerName);
  }

  // Publish credentials only after their broker routing has been committed.
  // Transition listeners must never observe broker B's token at broker A's URL.
  if (token) {
    if (native) setLocalStorageItem(NATIVE_CREDENTIAL_TARGET_KEY, native.tcpAddr);
    setLocalStorageItem('auth_token', token);
  }
  if ((token || brokerChanged) && options.notifyAuthTokenUpdate !== false) emitAuthTokenUpdated();
  // Login callers commit account identity and tokens together in the store.
  // Let that commit publish the transition once, with the complete identity,
  // instead of resetting market connections here and again at the store commit.
  const routingChanged = brokerChanged || connectionInputKeys.some(
    (key, index) => (getLocalStorageItem(key) || '') !== previousConnectionInputs[index],
  );
  // Preparing credentials for an unchanged broker does not change ownership
  // or routing, and must not reconnect the public chart before sending Login.
  if (options.notifySessionChange !== false
    && (options.notifySessionChange !== 'routing-changes' || token || routingChanged)) {
    emitSessionChange(token ? 'login' : 'broker_url_change');
  }
}

// ─── Runtime Input Accessors ─────────────────────────────────────────────────

/** Step 1 — Broker server URL persisted after user selects broker + logs in. */
export function getServerUrl(): string {
  if (typeof window === 'undefined') return '';
  if (!isDesktopBackendTarget()) return getBackendTarget();

  const raw = (getLocalStorageItem('server_url') || '').trim().replace(/\/+$/, '');
  if (!raw) return getCurrentValidMarketOrigin();

  const normalized = normalizeOptionalMarketHttpUrl(raw);
  if (!normalized) {
    return getCurrentValidMarketOrigin();
  }
  if (isPort8091Url(normalized)) {
    return getCurrentValidMarketOrigin() || normalized;
  }

  return normalized;
}

const computeCredentialsAreBoundToDeployment = (): boolean => {
  const brokerId = String(getLocalStorageItem('broker_id') || getLocalStorageItem('rtx_broker_id') || '').trim();
  const server = String(getLocalStorageItem('server_url') || getLocalStorageItem('backend_url') || '').trim();
  if (isDesktopBackendTarget()) {
    // Saved desktop credentials belong to a selected broker, never to a
    // packaged default that happens to be available after routing is lost.
    // Keep direct HTTP/IP/local deployments, but require their saved scope.
    if (!brokerId || !server) return false;
    try {
      const selected = new URL(server);
      if (!['http:', 'https:'].includes(selected.protocol) || selected.username || selected.password) return false;
    } catch {
      return false;
    }
    const native = readNativeCredentialTarget();
    if (native) {
      return Boolean(native.brokerId)
        && normalizeBrokerIdKey(brokerId) === normalizeBrokerIdKey(native.brokerId)
        && matchesNativeCredentialOrigin(server, native)
        && (!native.generation || getLocalStorageItem(NATIVE_CREDENTIAL_TARGET_KEY) === native.tcpAddr);
    }
    return true;
  }
  const config = getRuntimeBrokerConfiguration();
  if (!config.valid || !config.brokerId || !config.apiHost) return false;
  const deployment = createWebCredentialDeployment(config);
  if (brokerId !== deployment.brokerId || normalizeConfiguredHttpBase(server) !== deployment.backendUrl) return false;
  const fingerprint = checkWebCredentialDeployment(getLocalStorageItem(CONFIGURED_WEB_SESSION_KEY), deployment);
  if (!fingerprint.matches) return false;
  const storedMarketUrls = [getLocalStorageItem('market_api_url'), getSessionStorageItem('market_api_url')]
    .filter(value => value !== null);
  if (storedMarketUrls.some(value => normalizeConfiguredHttpBase(value) !== deployment.marketApiUrl)
    || (!fingerprint.complete && !storedMarketUrls.length && deployment.externalApiUrl !== deployment.backendUrl)) return false;
  const tokens = [
    getLocalStorageItem('auth_token') || getSessionStorageItem('auth_token'),
    getLocalStorageItem('refresh_token') || getSessionStorageItem('refresh_token'),
  ];
  return tokens.every((token) => {
    if (!token || token.split('.').length !== 3) return true;
    try {
      const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      const claimedBroker = payload?.broker_id ?? payload?.brokerId;
      return claimedBroker === undefined || String(claimedBroker).trim() === config.brokerId;
    } catch {
      // Some supported backends issue opaque bearer credentials. Decoding a
      // claim is an additional ownership check, never frontend authorization.
      return true;
    }
  });
};

const ensureHotAuthCacheFresh = (): boolean => {
  if (hotAuthCacheValid) return true;
  if (!canUseHotAuthCache()) return false;
  const bound = computeCredentialsAreBoundToDeployment();
  hotCachedCredentialsBound = bound;
  hotCachedAccessToken = bound
    ? (getLocalStorageItem('auth_token') || getSessionStorageItem('auth_token') || null)
    : null;
  hotCachedRefreshToken = bound
    ? (getLocalStorageItem('refresh_token') || getSessionStorageItem('refresh_token') || null)
    : null;
  hotAuthCacheValid = true;
  return true;
};

/** Step 3 — Access token stored after successful login. */
export function getAccessToken(): string | null {
  if (ensureHotAuthCacheFresh()) {
    return hotCachedAccessToken;
  }
  if (typeof window === 'undefined' || !computeCredentialsAreBoundToDeployment()) return null;
  return getLocalStorageItem('auth_token') || getSessionStorageItem('auth_token') || null;
}

/** Prevent a restored token or refresh token from crossing deployment ownership. */
export function credentialsAreBoundToDeployment(): boolean {
  if (typeof window !== 'undefined' && ensureHotAuthCacheFresh()) {
    return hotCachedCredentialsBound;
  }
  return computeCredentialsAreBoundToDeployment();
}

/** Resolve password ownership separately from the primary token-cache scope. */
export const getCommittedPasswordServerUrl = (scope: CommittedBrokerAccountSessionScope): string => {
  if (!scope.authenticated || !scope.brokerId || !scope.serverUrl) return '';
  const current = createCommittedBrokerAccountSessionScope({ authenticated: true, accountId: scope.accountId });
  if (scope.brokerId !== current.brokerId || scope.serverUrl !== current.serverUrl) return '';
  if (isDesktopBackendTarget()) return scope.serverUrl;
  const config = getRuntimeBrokerConfiguration();
  return config.valid && scope.brokerId === config.brokerId && scope.serverUrl === config.apiHost
    && computeCredentialsAreBoundToDeployment() ? config.apiHostExt : '';
};

export function getRefreshToken(): string | null {
  if (typeof window === 'undefined') return null;
  if (ensureHotAuthCacheFresh()) {
    return hotCachedRefreshToken;
  }
  if (!computeCredentialsAreBoundToDeployment()) return null;
  return getLocalStorageItem('refresh_token') || getSessionStorageItem('refresh_token') || null;
}

/** Current account login (numeric MT5 login). */
export function getAccountLogin(): number | null {
  if (typeof window === 'undefined') return null;

  const activeLogin = readStoredActiveAccountLogin();
  const committed = committedBrokerAccountSessionScope;
  if (activeLogin && (!committed.authenticated
    || (committed.accountId === activeLogin && committed.brokerId === readCurrentBrokerId()))) {
    return Number(activeLogin);
  }

  // Zustand persists accountId in localStorage under 'trading-app-storage'
  const storeRaw = getLocalStorageItem('trading-app-storage');
  if (storeRaw) {
    try {
      const parsed = JSON.parse(storeRaw);
      const id = Number.parseInt(String(parsed?.state?.accountId ?? ''), 10);
      if (Number.isFinite(id) && id > 0) return id;
    } catch { /* ignore */ }
  }

  // Fallback: direct keys
  const directKeys = ['rtx_saved_username', 'rtx_last_login'];
  for (const key of directKeys) {
    const raw = getLocalStorageItem(key);
    const parsed = Number.parseInt(String(raw ?? ''), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  return null;
}

// ─── Step 4 — Build WS Origins ──────────────────────────────────────────────

/** Convert HTTP broker origin to WSS and append a path.
 *  e.g. https://broker.example → wss://broker.example/ws/v2 */
export function getBrokerWsHost(serverUrl: string): string {
  const trimmed = String(serverUrl || '').trim();
  if (!trimmed) return '';

  const authority = trimmed
    .replace(/^[a-z][a-z\d+.-]*:\/\//i, '')
    .replace(/^\/+/, '')
    .split(/[/?#]/)[0];
  const host = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
  if (host) return host.replace(/\/+$/, '');

  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    return parsed.host;
  } catch {
    return trimmed
      .replace(/^https?:\/\//i, '')
      .replace(/^\/+/, '')
      .split(/[/?#]/)[0]
      .replace(/\/+$/, '');
  }
}

const appendTokenToWsUrl = (url: string, token: string): string => {
  const hashIndex = url.indexOf('#');
  const withoutHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const queryIndex = withoutHash.indexOf('?');

  if (queryIndex < 0) {
    return `${withoutHash}?token=${encodeURIComponent(token)}${hash}`;
  }

  const base = withoutHash.slice(0, queryIndex);
  const params = new URLSearchParams(withoutHash.slice(queryIndex + 1));
  params.set('token', token);
  return `${base}?${params.toString()}${hash}`;
};

const getBrokerWsProtocol = (serverUrl: string): string => {
  const trimmed = String(serverUrl || '').trim();
  if (!trimmed) {
    if (typeof window === 'undefined' || !window.location?.protocol) return 'wss:';
    return window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  }

  const normalized = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(normalized);
    return parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  } catch {
    if (trimmed.startsWith('//')) {
      return window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    }
    return trimmed.toLowerCase().startsWith('https://') ? 'wss:' : 'ws:';
  }
};

function httpToWss(serverUrl: string): string {
  const host = getBrokerWsHost(serverUrl);
  const protocol = getBrokerWsProtocol(serverUrl);
  return host ? `${protocol}//${host}` : '';
}

function appendWsFeedPath(wsOrigin: string): string {
  if (!wsOrigin) return '';

  const trimmed = wsOrigin.replace(/\/+$/, '');
  return /\/ws\/feed$/i.test(trimmed) ? trimmed : `${trimmed}/ws/feed`;
}

function appendWsV2Path(wsOrigin: string): string {
  if (!wsOrigin) return '';

  const trimmed = wsOrigin.replace(/\/+$/, '');
  return /\/ws\/v2$/i.test(trimmed) ? trimmed : `${trimmed}/ws/v2`;
}

function normalizeWsUrlToFeed(wsUrl: string): string {
  const normalized = normalizeWsUrl(wsUrl);
  if (!normalized) return '';
  if (/\/ws\/feed(?:[?#].*)?$/i.test(normalized)) return normalized;

  try {
    const parsed = new URL(normalized);
    parsed.pathname = '/ws/feed';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return appendWsFeedPath(normalized.replace(/\/ws\/v2(?:[?#].*)?$/i, ''));
  }
}

function normalizeWsUrlToV2(wsUrl: string): string {
  const normalized = normalizeWsUrl(wsUrl);
  if (!normalized) return '';
  if (/\/ws\/v2(?:[?#].*)?$/i.test(normalized)) {
    return normalized.replace(/[?#].*$/, '');
  }

  try {
    const parsed = new URL(normalized);
    parsed.pathname = '/ws/v2';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return appendWsV2Path(normalized.replace(/\/ws\/feed(?:[?#].*)?$/i, ''));
  }
}

const getRuntimeMarketOrigin = (): string => {
  if (!isDesktopBackendTarget()) return getBackendTarget();

  const currentMarketOrigin = getCurrentValidMarketOrigin();
  if (isValidMarketOrigin(currentMarketOrigin)) return currentMarketOrigin;

  return getServerUrl();
};

const canUseStoredWsUrl = (candidate: string, marketOrigin: string): boolean =>
  Boolean(
    candidate
    && isUrlLikeWsEndpointValue(candidate)
    && (isDesktopBackendTarget() || isPublicBrokerWsUrl(candidate))
    && !(isPort8091Url(candidate) && isValidMarketOrigin(marketOrigin))
  );

const pickStoredWsUrl = (candidates: string[], marketOrigin: string): string => {
  for (const candidate of candidates) {
    if (canUseStoredWsUrl(candidate, marketOrigin)) return candidate;
  }

  return '';
};

/**
 * Label the quote feed socket with the active broker id.
 *
 * The bridge accepts `/ws/feed` without any credential; `broker_id` is only a
 * plain identifier used for backend logging and subscription acknowledgements.
 */
const appendFeedBrokerIdToWsUrl = (url: string): string => {
  if (!url) return '';
  const brokerId = getFeedBrokerId();
  if (!brokerId) return url;

  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has('broker_id')) {
      parsed.searchParams.set('broker_id', brokerId);
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    if (/[?&]broker_id=/.test(url)) return url;
    const separator = url.includes('?') ? '&' : '?';
    return `${url}${separator}broker_id=${encodeURIComponent(brokerId)}`;
  }
};

/** Build authenticated WebSocket URI for the /ws/v2 endpoint (candles, account, positions). */
export function buildBrokerWsV2Uri(token?: string | null): string {
  if (!isDesktopBackendTarget()) {
    const config = getRuntimeBrokerConfiguration();
    if (!config.valid) return '';
    const base = normalizeWsUrlToV2(getPublicWsTarget());
    // Explicit tokens are used during an already scoped login handshake. A
    // restored token is available only through the ownership-checked accessor.
    const activeToken = token !== undefined ? token : getAccessToken();
    return toLocalDevProxyWsUrl(activeToken ? appendTokenToWsUrl(base, activeToken) : base);
  }
  const server = getRuntimeMarketOrigin();
  const activeToken = token !== undefined ? token : getAccessToken();
  const storedWsCandidate = typeof window !== 'undefined'
    ? normalizeWsUrlToV2(getLocalStorageItem('ws_url') || '')
    : '';
  const storedFeedCandidate = typeof window !== 'undefined'
    ? normalizeWsUrlToV2(getLocalStorageItem('feed_url') || '')
    : '';
  const storedWsUrl = pickStoredWsUrl([storedWsCandidate, storedFeedCandidate], server);
  const fallback = normalizeWsUrlToV2(
    getRuntimeConfigValue(['WS_HOST', 'VITE_WS_HOST', 'VITE_RTX5_WS_URL', 'VITE_WS_URL', 'VITE_MARKET_WS_URL'])
    || getPublicWsTarget()
    || ''
  );
  const secureStoredWsUrl = forceWssForHttpsFrontend(storedWsUrl);
  const secureFallback = forceWssForHttpsFrontend(fallback);
  if (secureStoredWsUrl) {
    return toLocalDevProxyWsUrl(activeToken ? appendTokenToWsUrl(secureStoredWsUrl, activeToken) : secureStoredWsUrl);
  }
  if (!server) {
    return toLocalDevProxyWsUrl(activeToken ? (secureFallback ? appendTokenToWsUrl(secureFallback, activeToken) : '') : secureFallback);
  }

  const brokerOrigin = forceWssForHttpsFrontend(httpToWss(server));
  const base = brokerOrigin ? `${brokerOrigin}/ws/v2` : secureFallback;
  return toLocalDevProxyWsUrl(activeToken ? appendTokenToWsUrl(base, activeToken) : base);
}

/** Build WebSocket URI for the /ws/feed endpoint (live bid/ask quotes). */
export function buildBrokerWsFeedUri(): string {
  if (!isDesktopBackendTarget()) {
    if (!getRuntimeBrokerConfiguration().valid) return '';
    return toLocalDevProxyWsUrl(appendFeedBrokerIdToWsUrl(normalizeWsUrlToFeed(getPublicWsTarget())));
  }
  const server = getRuntimeMarketOrigin();
  const providedFeedUrl = normalizeWsUrl(getStoredUrlByKeys(['feed_url']));
  if (canUseStoredWsUrl(providedFeedUrl, server)) {
    return toLocalDevProxyWsUrl(appendFeedBrokerIdToWsUrl(forceWssForHttpsFrontend(providedFeedUrl)));
  }

  const providedWsUrl = normalizeWsUrlToFeed(getStoredUrlByKeys(['ws_url']));
  if (canUseStoredWsUrl(providedWsUrl, server)) {
    return toLocalDevProxyWsUrl(appendFeedBrokerIdToWsUrl(forceWssForHttpsFrontend(providedWsUrl)));
  }

  // Split-port bridges publish FEED_WS_URL separately from the trading host.
  // Honor it even when server_url is already set, so quotes do not follow :8090.
  const explicitFeedUrl = normalizeWsUrlToFeed(
    getRuntimeConfigValue(['FEED_WS_URL', 'FEED_WS_HOST', 'VITE_FEED_WS_URL', 'VITE_FEED_WS_HOST']),
  );
  if (canUseStoredWsUrl(explicitFeedUrl, server)) {
    return toLocalDevProxyWsUrl(appendFeedBrokerIdToWsUrl(forceWssForHttpsFrontend(explicitFeedUrl)));
  }

  const fallback = normalizeWsUrlToFeed(
    getRuntimeConfigValue(['WS_HOST', 'VITE_WS_HOST', 'VITE_MARKET_WS_URL', 'VITE_RTX5_WS_URL', 'VITE_WS_URL'])
    || getPublicWsTarget()
    || ''
  );
  if (!server) return toLocalDevProxyWsUrl(appendFeedBrokerIdToWsUrl(forceWssForHttpsFrontend(fallback)));
  return toLocalDevProxyWsUrl(appendFeedBrokerIdToWsUrl(forceWssForHttpsFrontend(appendWsFeedPath(httpToWss(server)))));
}

/** Build REST API v2 base URL. */
export function buildBrokerApiV2(path = ''): string {
  const server = getServerUrl();
  if (!server) return '';
  const base = `${server}/api/v2`;
  return path ? `${base}${path.startsWith('/') ? '' : '/'}${path}` : base;
}

// ─── Step 5 — Runtime Inputs Ready Check ─────────────────────────────────────

/** All three runtime inputs must be available before WebSocket connections are opened. */
export function isSessionReady(): boolean {
  const server = getServerUrl();
  const token = getAccessToken();
  const ready = Boolean(server && token);
  if (!ready) {
    console.warn(`[BrokerSession] isSessionReady=false | server_url=${server ? 'SET' : 'MISSING'} | auth_token=${token ? 'SET' : 'MISSING'}`);
  }
  return ready;
}

// ─── Convenience: get the broker WebSocket URL used by config/api.ts ─────────

/** Called by config/api.ts updateDynamicUrls(). */
export function getWsV2Url(): string {
  return buildBrokerWsV2Uri();
}

export function getWsFeedUrl(): string {
  return buildBrokerWsFeedUri();
}

/** Helper: extract server URL from socket URI for reconnect checks. */
export function getSocketServerOrigin(): string {
  if (!isDesktopBackendTarget()) return getPublicWsTarget();
  const server = getServerUrl();
  if (!server) return '';
  return httpToWss(server);
}
