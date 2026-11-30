export const CONFIGURED_WEB_SESSION_KEY = 'rtx_configured_web_session_v1';

type DeploymentScope = {
  brokerId: string;
  backendUrl: string;
  externalApiUrl: string;
  marketApiUrl: string;
  wsOrigin: string;
};

export const normalizeConfiguredBrokerId = (value: unknown): string => String(value || '').trim();

export const normalizeConfiguredHttpBase = (value: unknown): string => {
  try {
    const parsed = new URL(String(value || '').trim());
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) return '';
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch { return ''; }
};

export const normalizeConfiguredWsOrigin = (value: unknown): string => {
  try {
    const parsed = new URL(String(value || '').trim());
    if (!['wss:', 'ws:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) return '';
    return parsed.origin;
  } catch { return ''; }
};

export const createWebCredentialDeployment = (configuration: {
  brokerId: string;
  apiHost: string;
  apiHostExt: string;
  wsHost: string;
}): DeploymentScope => ({
  brokerId: configuration.brokerId,
  backendUrl: configuration.apiHost,
  externalApiUrl: configuration.apiHostExt,
  marketApiUrl: configuration.apiHostExt,
  wsOrigin: configuration.wsHost,
});

/** Match a saved deployment fingerprint. Boot additionally verifies legacy endpoints against persisted routes. */
export const checkWebCredentialDeployment = (raw: string | null, configured: DeploymentScope) => {
  if (!raw) return { matches: raw === null, complete: false };
  try {
    const previous = JSON.parse(raw);
    if (!previous || typeof previous !== 'object' || Array.isArray(previous)) return { matches: false, complete: false };
    const complete = ['externalApiUrl', 'marketApiUrl', 'wsOrigin'].some(key => key in previous);
    const matches = normalizeConfiguredBrokerId(previous.brokerId) === configured.brokerId
      && normalizeConfiguredHttpBase(previous.backendUrl) === configured.backendUrl
      && (!complete || normalizeConfiguredHttpBase(previous.externalApiUrl) === configured.externalApiUrl
        && normalizeConfiguredHttpBase(previous.marketApiUrl) === configured.marketApiUrl
        && normalizeConfiguredWsOrigin(previous.wsOrigin) === configured.wsOrigin);
    return { matches, complete };
  } catch { return { matches: false, complete: false }; }
};

