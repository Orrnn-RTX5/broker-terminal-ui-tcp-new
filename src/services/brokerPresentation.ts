import { normalizeBrokerServerUrl, toLocalDevProxyUrl } from '../config/api';
import { normalizeBrokerThemeColor } from './brokerThemeColor';
import { getRuntimeBrokerConfiguration, isConfiguredBrokerEndpoint, isDesktopBackendTarget, getRuntimeConfiguredBrokerId } from '../config/backendTarget.js';
import { getBrokerCaptionOwnerRoutingIds, isBrokerName, cleanVerifiedBrokerNameForEndpoint } from './brokerDisplayName';
import { rememberBrokerRoutingMetadata } from './brokerRoutingHandles';
import { assertBrokerRequestAllowed } from '../api/brokerRequestGuard';

export { normalizeBrokerThemeColor } from './brokerThemeColor';

export {
  BROKER_CHROME_EVENT,
  DEFAULT_LOGIN_TITLE,
  applyBrokerChrome,
  applyGuestBrokerChrome,
  applyTerminalWindowTitle,
  getBrokerChrome,
  getLoginTitle,
  type BrokerChromeState,
} from './brokerChrome';

export interface BrokerPresentationConfig {
  logo_url?: string;
  theme_color?: string;
  broker_name?: string;
  server_name?: string;
  owner?: { brokerId: string; serverUrl: string };
}

export interface BrokerPresentationSource {
  broker_id?: string | number;
  broker_name?: string;
  displayName?: string;
  logo_url?: string;
  theme_color?: string;
  [key: string]: unknown;
}

const ABSOLUTE_ASSET_URL = /^(?:https?:|data:|blob:)/i;

export const buildBrokerPresentationUrl = (
  serverUrl: unknown,
  brokerId: unknown,
): string => {
  const baseUrl = normalizeBrokerServerUrl(String(serverUrl || '').trim()).replace(/\/+$/, '');
  const id = String(brokerId || '').trim();
  if (!baseUrl || !id) return '';

  try {
    const url = new URL(`${baseUrl}/api/v2/broker/config`);
    url.searchParams.set('broker_id', id);
    return url.toString();
  } catch {
    return '';
  }
};

export const isPlaceholderBrokerLogoUrl = (value: unknown): boolean =>
  /(?:^|\/)(?:assets\/logo\.png|brand\/terminal-icon\.png|brand\/rtx5-app-icon\.png)(?:[?#].*)?$/i.test(String(value || '').trim());

const upgradeSameOriginHttps = (value: string): string => {
  const trimmed = String(value || '').trim();
  if (!trimmed || typeof window === 'undefined' || window.location?.protocol !== 'https:') {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' && parsed.host === window.location.host) {
      parsed.protocol = 'https:';
      return parsed.toString();
    }
  } catch {
    // Keep non-URL values unchanged.
  }
  return trimmed;
};

const appendPresentationLogoVersion = (url: string, versionHint: unknown): string => {
  const trimmed = String(url || '').trim();
  const version = String(versionHint || '').trim();
  if (!trimmed || !version || /^(?:data:|blob:)/i.test(trimmed)) return trimmed;
  if (/[?&](?:v|version|t)=[^&]+/i.test(trimmed)) return trimmed;
  const sep = trimmed.includes('?') ? '&' : '?';
  return `${trimmed}${sep}v=${encodeURIComponent(version)}`;
};

/** Resolve a broker-provided asset against that broker's own origin. */
export const resolveBrokerPresentationAssetUrl = (
  value: unknown,
  serverUrl: unknown,
): string => {
  const raw = String(value || '').trim();
  if (!raw || isPlaceholderBrokerLogoUrl(raw)) return '';
  if (ABSOLUTE_ASSET_URL.test(raw)) return upgradeSameOriginHttps(raw);
  if (raw.startsWith('//')) {
    const proto = typeof window !== 'undefined' && window.location?.protocol === 'http:' ? 'http:' : 'https:';
    return `${proto}${raw}`;
  }

  const baseUrl = normalizeBrokerServerUrl(String(serverUrl || '').trim()).replace(/\/+$/, '');
  if (!baseUrl) return '';

  try {
    return upgradeSameOriginHttps(new URL(raw, `${baseUrl}/`).toString());
  } catch {
    return '';
  }
};

export const normalizeBrokerPresentationConfig = (
  payload: unknown,
  serverUrl?: unknown,
): BrokerPresentationConfig | null => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;

  const raw = payload as Record<string, unknown>;
  const rawLogo = isPlaceholderBrokerLogoUrl(raw.logo_url) ? '' : raw.logo_url;
  const baseLogoUrl = resolveBrokerPresentationAssetUrl(rawLogo, serverUrl)
    || upgradeSameOriginHttps(String(rawLogo || '').trim());
  const logoUrl = appendPresentationLogoVersion(baseLogoUrl, raw.logo_version || raw.logo_updated_at);
  const themeColor = normalizeBrokerThemeColor(raw.theme_color);
  const brokerName = isBrokerName(raw.broker_name) ? String(raw.broker_name).trim() : '';
  const serverName = [raw.server_name, raw.serverName].filter(isBrokerName)
    .map(value => String(value).trim()).find(Boolean) || '';
  if (!logoUrl && !themeColor && !brokerName && !serverName) return null;

  return {
    ...(logoUrl ? { logo_url: logoUrl } : {}),
    ...(themeColor ? { theme_color: themeColor } : {}),
    ...(brokerName ? { broker_name: brokerName } : {}),
    ...(serverName ? { server_name: serverName } : {}),
  };
};

/**
 * Reads optional visual metadata from the broker selected in the desktop
 * directory. It never changes API routing or blocks the health/login flow.
 */
export async function loadBrokerPresentation(
  broker: Pick<BrokerPresentationSource, 'broker_id'> & { server_url?: string },
  signal?: AbortSignal,
): Promise<BrokerPresentationConfig | null> {
  const url = buildBrokerPresentationUrl(broker.server_url, broker.broker_id);
  if (!url) return null;
  if (!isDesktopBackendTarget() && String(broker.broker_id) !== getRuntimeConfiguredBrokerId()) return null;
  assertBrokerRequestAllowed(url);

  const response = await fetch(toLocalDevProxyUrl(url), {
    signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
  });
  if (!response.ok) return null;

  const payload = await response.json();
  if (payload?.broker_id !== undefined && String(payload.broker_id).trim() && String(payload.broker_id).trim() !== String(broker.broker_id).trim()) {
    return null;
  }
  if (!isDesktopBackendTarget() && (!isConfiguredBrokerEndpoint(url, 'http')
    || String(broker.broker_id) !== getRuntimeConfiguredBrokerId()
    || (payload?.broker_id !== undefined && String(payload.broker_id) !== getRuntimeConfiguredBrokerId()))) return null;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    rememberBrokerRoutingMetadata({ ...payload, broker_id: broker.broker_id, server_url: broker.server_url });
  }
  const presentation = normalizeBrokerPresentationConfig(payload, broker.server_url);
  return presentation ? {
    ...presentation,
    owner: { brokerId: String(broker.broker_id).trim(), serverUrl: url },
  } : null;
}

export const mergeBrokerPresentation = <T extends BrokerPresentationSource>(
  broker: T,
  presentation: BrokerPresentationConfig | null,
): T => {
  if (!presentation) return broker;
  const owner = String(broker.broker_id ?? '').trim();
  if (presentation.owner && (presentation.owner.brokerId !== owner
    || presentation.owner.serverUrl !== buildBrokerPresentationUrl(broker.server_url, owner))) return broker;

  const logoUrl = presentation.logo_url || String(broker.logo_url || '').trim();
  const themeColor = presentation.theme_color || normalizeBrokerThemeColor(broker.theme_color);
  const directoryName = String(broker.broker_name || '').trim();
  const hasTcpDirectoryIdentity = Boolean(String(broker.tcp_addr || '').trim() && directoryName);
  const brokerName = hasTcpDirectoryIdentity ? directoryName : (presentation.broker_name || directoryName);
  const configuration = getRuntimeBrokerConfiguration();
  const routingIds = getBrokerCaptionOwnerRoutingIds(owner, [
    broker.lookup_alias, broker.feed_broker_id, broker.feedBrokerId,
    ...(Array.isArray(broker.aliases) ? broker.aliases : []),
  ], configuration, broker.server_url).concat(configuration.lookupOnlyHandles ?? []);
  const displayName = [presentation.broker_name, presentation.server_name, broker.displayName]
    .map(value => cleanVerifiedBrokerNameForEndpoint(value, owner, broker.server_url, ...routingIds)).find(Boolean) || '';
  if (
    logoUrl === String(broker.logo_url || '').trim()
    && themeColor === normalizeBrokerThemeColor(broker.theme_color)
    && brokerName === directoryName
    && displayName === String(broker.displayName || '').trim()
  ) {
    return broker;
  }

  return {
    ...broker,
    ...(brokerName ? { broker_name: brokerName } : {}),
    ...(displayName ? { displayName } : {}),
    ...(logoUrl ? { logo_url: logoUrl } : {}),
    ...(themeColor ? { theme_color: themeColor } : {}),
  };
};
