import { WEB_TERMINAL_SSO_SESSION_KEY } from '../app/session/sessionIdentity';
import { clearCachedAccountSessions } from '../services/accountSessionCache';
import {
  getRuntimeBrokerConfiguration,
  isDesktopBackendTarget,
} from '../config/backendTarget.js';
import { credentialsAreBoundToDeployment, emitSessionChange, persistBrokerSessionDiscovery } from '../services/brokerSession';
import {
  CONFIGURED_WEB_SESSION_KEY,
  checkWebCredentialDeployment,
  createWebCredentialDeployment,
  normalizeConfiguredBrokerId,
  normalizeConfiguredHttpBase,
  normalizeConfiguredWsOrigin,
} from '../services/webCredentialDeployment';

export { CONFIGURED_WEB_SESSION_KEY } from '../services/webCredentialDeployment';

// Tokens and deployment-bound session identity. These never reach another deployment.
// account_login is the active-session identity (fallback routing login), so it is cleared with the session.
const ACTIVE_SESSION_KEYS = [
  'auth_token', 'refresh_token', 'token_expires_at', 'api_base_url',
  'account_login', WEB_TERMINAL_SSO_SESSION_KEY,
  'rtx_saved_password', 'rtx_user', 'mt5_credentials', 'mt5_auto_login',
  'feed_broker_id',
  'rtx_last_authenticated_broker_id',
];

// The remembered login (rtx_last_login, rtx_saved_username) is not a credential and is deliberately
// NOT listed above: it survives a deployment change so the login form stays prefilled. rtx_saved_accounts_v1
// and the password vault are never touched here either.

const ROUTING_AND_PRESENTATION_KEYS = [
  'server_url', 'backend_url', 'market_api_url', 'rtx_broker_server',
  'ws_url', 'feed_url', 'feed_status_url', 'logo_url', 'broker_name',
  'broker_theme_color', 'rtx_broker_presentation_v1',
];

const clearPersistedActiveAccount = (storage: Storage): void => {
  const raw = storage.getItem('trading-app-storage');
  if (!raw) return;
  try {
    // Some older preference records also embedded saved-account credentials.
    // Strip those legacy fields before writing the remaining preferences.
    const persisted = JSON.parse(raw, (key, value) =>
      ['password', 'authSecret', 'authToken', 'refreshToken'].includes(key) ? undefined : value);
    if (!persisted?.state || typeof persisted.state !== 'object') return;
    // Older releases persisted authentication too. Retain preferences and any
    // saved-account records, but never rehydrate another deployment's identity.
    for (const key of ['accountId', 'isAuthenticated', 'authToken', 'refreshToken', 'tokenExpiresAt']) {
      delete persisted.state[key];
    }
    storage.setItem('trading-app-storage', JSON.stringify(persisted));
  } catch {
    // A malformed preference record contains no usable authenticated identity.
  }
};

/** Reconcile deployment ownership before the authenticated module can load. */
export const ensureConfiguredWebSession = (): boolean => {
  if (typeof window === 'undefined' || isDesktopBackendTarget()) return true;
  try {
    const storage = window.localStorage;
    const session = window.sessionStorage;
    const configuration = getRuntimeBrokerConfiguration();
    const { brokerId } = configuration;
    if (!configuration.valid || !brokerId || !configuration.apiHost) {
      clearCachedAccountSessions();
      [...ACTIVE_SESSION_KEYS, ...ROUTING_AND_PRESENTATION_KEYS, 'broker_id', 'rtx_broker_id'].forEach((key) => {
        storage.removeItem(key);
        session.removeItem(key);
      });
      clearPersistedActiveAccount(storage);
      storage.removeItem(CONFIGURED_WEB_SESSION_KEY);
      emitSessionChange('broker_url_change');
      return false;
    }
    const scope = createWebCredentialDeployment(configuration);
    const fingerprint = checkWebCredentialDeployment(storage.getItem(CONFIGURED_WEB_SESSION_KEY), scope);

    const values = (...keys: string[]) => [storage, session].flatMap(area =>
      keys.map(key => area.getItem(key)).filter((value): value is string => value !== null));
    const storedBrokers = values('broker_id', 'rtx_broker_id', 'rtx_last_authenticated_broker_id');
    // rtx_broker_server is also a display label written by the login forms.
    // Only a canonical primary route can establish stored credential ownership.
    const storedPrimaryUrls = values('server_url', 'backend_url');
    const storedMarketUrls = values('market_api_url');
    const storedWsUrls = values('ws_url');
    const hasCredentials = Boolean(
      storage.getItem('auth_token') || session.getItem('auth_token')
        || storage.getItem('refresh_token') || session.getItem('refresh_token'),
    );
    const storedRoutingMatches = storedBrokers.every(value => normalizeConfiguredBrokerId(value) === scope.brokerId)
      && storedPrimaryUrls.every(value => normalizeConfiguredHttpBase(value) === scope.backendUrl)
      && storedMarketUrls.every(value => normalizeConfiguredHttpBase(value) === scope.marketApiUrl)
      && storedWsUrls.every(value => normalizeConfiguredWsOrigin(value) === scope.wsOrigin)
      && (!hasCredentials || credentialsAreBoundToDeployment());
    // Older fingerprints only contained broker and primary URL. Keep their
    // credentials only when the persisted routes establish the other endpoints.
    const legacyRoutingKnown = Boolean(storedBrokers.length && storedPrimaryUrls.length && storedMarketUrls.length
      && (storedWsUrls.length || scope.wsOrigin.replace(/^ws/, 'http') === scope.backendUrl));
    const matches = fingerprint.matches && storedRoutingMatches
      && (!hasCredentials || fingerprint.complete || legacyRoutingKnown);

    if (!matches) {
      clearCachedAccountSessions();
      ACTIVE_SESSION_KEYS.forEach((key) => {
        storage.removeItem(key);
        session.removeItem(key);
      });
      ROUTING_AND_PRESENTATION_KEYS.forEach((key) => {
        storage.removeItem(key);
        session.removeItem(key);
      });
      clearPersistedActiveAccount(storage);
      // Reuse the normal broker transition so endpoint/feed state and session
      // listeners are updated together, without importing the trading store.
      // Clear credentials first so no transition listener sees the old token.
      persistBrokerSessionDiscovery({
        broker_id: brokerId,
        backend_url: scope.backendUrl,
        market_api_url: scope.marketApiUrl,
        server_url: scope.backendUrl,
      });
    }
    // Routing is repaired even when the HTTP session ownership is unchanged.
    // Older releases could persist a public socket from a different broker.
    const socketOrigin = new URL(configuration.wsHost);
    socketOrigin.pathname = '/ws/v2';
    socketOrigin.search = '';
    socketOrigin.hash = '';
    storage.setItem('ws_url', socketOrigin.toString());
    socketOrigin.pathname = '/ws/feed';
    storage.setItem('feed_url', socketOrigin.toString());
    storage.setItem('broker_id', configuration.brokerId);
    storage.setItem('rtx_broker_id', configuration.brokerId);
    storage.setItem('feed_broker_id', configuration.feedBrokerId || configuration.brokerId);
    storage.setItem('server_url', configuration.apiHost);
    storage.setItem('backend_url', configuration.apiHost);
    storage.setItem('market_api_url', configuration.apiHostExt);
    storage.setItem('rtx_broker_server', configuration.apiHost);
    storage.setItem(CONFIGURED_WEB_SESSION_KEY, JSON.stringify(scope));
    return matches;
  } catch {
    // If ownership cannot be checked, open the login screen rather than start
    // an authenticated request with an unverified stored broker session.
    return false;
  }
};
