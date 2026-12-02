import { normalizeBrokerServerUrl, toLocalDevProxyUrl } from '../config/api';
import { isBrokerName } from './brokerDisplayName';
import { normalizeBrokerThemeColor } from './brokerThemeColor';
import { isConfiguredBrokerEndpoint, isDesktopBackendTarget, getRuntimeBrokerConfiguration, getRuntimeConfiguredBrokerId } from '../config/backendTarget.js';
import { NEUTRAL_TERMINAL_TITLE, resolveTerminalTitle } from './brokerDisplayName';
import { resolveServerDisplayLabel } from './brokerServerIdentity';
import { assertBrokerRequestAllowed } from '../api/brokerRequestGuard';

export { normalizeBrokerThemeColor } from './brokerThemeColor';

export const BROKER_CHROME_EVENT = 'rtx:broker-chrome';

export interface BrokerPresentationConfig {
  logo_url?: string;
  theme_color?: string;
  broker_name?: string;
}

export interface BrokerPresentationSource {
  broker_id?: string | number;
  broker_name?: string;
  logo_url?: string;
  theme_color?: string;
  [key: string]: unknown;
}

export interface BrokerChromeState {
  brokerId: string;
  brokerName: string;
  logoUrl: string;
  themeColor: string;
}

const ABSOLUTE_ASSET_URL = /^(?:https?:|data:|blob:)/i;
/** Neutral login/desktop title. No vendor string; prefer getLoginTitle(). */
export const DEFAULT_LOGIN_TITLE = NEUTRAL_TERMINAL_TITLE;
const originalFavicons = new WeakMap<HTMLLinkElement, { href: string; type: string | null }>();
let faviconUpdateSeq = 0;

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

const inferFaviconMimeType = (href: string): string | null => {
  const trimmed = String(href || '').trim();
  if (!trimmed) return null;
  const dataMime = /^data:(image\/[a-z0-9.+-]+)[;,]/i.exec(trimmed);
  if (dataMime) return dataMime[1].toLowerCase();
  let pathname: string;
  try {
    const base = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://broker.local';
    pathname = new URL(trimmed, base).pathname;
  } catch {
    pathname = trimmed.split(/[?#]/, 1)[0];
  }
  const ext = /\.([a-z0-9]+)$/i.exec(pathname)?.[1]?.toLowerCase();
  switch (ext) {
    case 'svg': return 'image/svg+xml';
    case 'ico': return 'image/x-icon';
    case 'png': return 'image/png';
    case 'webp': return 'image/webp';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'avif': return 'image/avif';
    default: return null;
  }
};

const normalizeFaviconLogoUrl = (rawLogoUrl: string): string => {
  const trimmed = String(rawLogoUrl || '').trim();
  if (!trimmed || isPlaceholderBrokerLogoUrl(trimmed)) return '';
  if (/^data:image\//i.test(trimmed) || /^blob:/i.test(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    return toLocalDevProxyUrl(upgradeSameOriginHttps(trimmed));
  }
  if (trimmed.startsWith('//')) {
    const proto = typeof window !== 'undefined' && window.location?.protocol === 'http:' ? 'http:' : 'https:';
    return toLocalDevProxyUrl(`${proto}${trimmed}`);
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('./')) {
    return trimmed;
  }
  return '';
};

const restoreOriginalFaviconLinks = (links: HTMLLinkElement[]): void => {
  for (const favicon of links) {
    const original = originalFavicons.get(favicon);
    if (!original) continue;
    if (favicon.getAttribute('href') !== original.href) favicon.setAttribute('href', original.href);
    if (original.type === null) favicon.removeAttribute('type');
    else favicon.setAttribute('type', original.type);
  }
};

const updateBrokerFavicon = (logoUrl: string): void => {
  if (typeof document === 'undefined' || !document.head) return;
  let links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'));
  if (links.length === 0) {
    const favicon = document.createElement('link');
    favicon.rel = 'icon';
    favicon.setAttribute('href', './favicon.png');
    favicon.type = 'image/png';
    document.head.appendChild(favicon);
    links = [favicon];
  }
  for (const favicon of links) {
    if (!originalFavicons.has(favicon)) {
      originalFavicons.set(favicon, {
        href: favicon.getAttribute('href') || './favicon.png',
        type: favicon.getAttribute('type'),
      });
    }
  }

  const nextHref = normalizeFaviconLogoUrl(logoUrl);
  if (!nextHref) {
    faviconUpdateSeq += 1;
    restoreOriginalFaviconLinks(links);
    return;
  }

  const nextType = inferFaviconMimeType(nextHref);
  let changed = false;
  for (const favicon of links) {
    if (favicon.getAttribute('href') !== nextHref) {
      favicon.setAttribute('href', nextHref);
      changed = true;
    }
    const currentType = favicon.getAttribute('type');
    if (nextType === null) {
      if (currentType !== null) {
        favicon.removeAttribute('type');
        changed = true;
      }
    } else if (currentType !== nextType) {
      favicon.setAttribute('type', nextType);
      changed = true;
    }
  }

  if (!changed) return;
  const updateSeq = ++faviconUpdateSeq;
  if (
    import.meta.env?.MODE !== 'test'
    && typeof Image !== 'undefined'
    && !/^data:image\//i.test(nextHref)
  ) {
    const probe = new Image();
    probe.onerror = () => {
      if (faviconUpdateSeq !== updateSeq) return;
      restoreOriginalFaviconLinks(links);
    };
    probe.src = nextHref;
  }
};

let currentChrome: BrokerChromeState = {
  brokerId: '',
  brokerName: '',
  logoUrl: '',
  themeColor: '',
};

export const getBrokerChrome = (): BrokerChromeState => currentChrome;

/**
 * White-label login title: broker display name from broker config when
 * configured, neutral fallback otherwise. Never a vendor default.
 */
export const getLoginTitle = (): string => {
  try {
    const config = getRuntimeBrokerConfiguration() as {
      brokerName?: unknown; defaultMt5Server?: unknown; brokerId?: unknown;
    } | null;
    // The build fallback DEFAULT_MT5_SERVER yields to the broker-published
    // server name once the broker config is available.
    return resolveServerDisplayLabel(resolveTerminalTitle({
      displayName: config?.brokerName,
      defaultMt5Server: config?.defaultMt5Server,
      brokerId: config?.brokerId,
    }));
  } catch {
    return NEUTRAL_TERMINAL_TITLE;
  }
};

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
  if (!logoUrl && !themeColor && !brokerName) return null;

  return {
    ...(logoUrl ? { logo_url: logoUrl } : {}),
    ...(themeColor ? { theme_color: themeColor } : {}),
    ...(brokerName ? { broker_name: brokerName } : {}),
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
  return normalizeBrokerPresentationConfig(payload, broker.server_url);
}

export const mergeBrokerPresentation = <T extends BrokerPresentationSource>(
  broker: T,
  presentation: BrokerPresentationConfig | null,
): T => {
  if (!presentation) return broker;

  const hasTcpDirectoryIdentity = Boolean(
    String((broker as { tcp_addr?: unknown }).tcp_addr || '').trim()
    && String(broker.broker_name || '').trim(),
  );
  const logoUrl = presentation.logo_url || String(broker.logo_url || '').trim();
  const themeColor = presentation.theme_color || normalizeBrokerThemeColor(broker.theme_color);
  const brokerName = hasTcpDirectoryIdentity
    ? String(broker.broker_name || '').trim()
    : (presentation.broker_name || String(broker.broker_name || '').trim());
  if (
    logoUrl === String(broker.logo_url || '').trim()
    && themeColor === normalizeBrokerThemeColor(broker.theme_color)
    && brokerName === String(broker.broker_name || '').trim()
  ) {
    return broker;
  }

  return {
    ...broker,
    ...(brokerName ? { broker_name: brokerName } : {}),
    ...(logoUrl ? { logo_url: logoUrl } : {}),
    ...(themeColor ? { theme_color: themeColor } : {}),
  };
};

/**
 * Paints selected-broker identity onto the desktop chrome. Routing, health,
 * and login stay on the directory server_url — this only updates visuals.
 */
export const applyBrokerChrome = (
  input: Partial<BrokerChromeState> & { updateLoginTitle?: boolean } = {},
): BrokerChromeState => {
  currentChrome = {
    brokerId: String(input.brokerId || '').trim(),
    brokerName: String(input.brokerName || '').trim(),
    logoUrl: String(input.logoUrl || '').trim(),
    themeColor: normalizeBrokerThemeColor(input.themeColor),
  };

  if (typeof document === 'undefined') return currentChrome;
  updateBrokerFavicon(currentChrome.logoUrl);

  const root = document.documentElement;
  if (currentChrome.brokerId) root.setAttribute('data-broker-id', currentChrome.brokerId);
  else root.removeAttribute('data-broker-id');

  if (currentChrome.themeColor) root.style.setProperty('--rtx-broker-accent', currentChrome.themeColor);
  else root.style.removeProperty('--rtx-broker-accent');

  if (input.updateLoginTitle) {
    const loginTitle = getLoginTitle();
    const chromeName = currentChrome.brokerName.trim();
    // Broker name renders once: drop it when it repeats the login title.
    const title = chromeName && chromeName.toLowerCase() !== loginTitle.toLowerCase()
      ? `${loginTitle} - ${currentChrome.brokerName}`
      : loginTitle;
    document.title = title;
    if (typeof window !== 'undefined') {
      window.electron?.window?.setTitle?.(title);
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<BrokerChromeState>(BROKER_CHROME_EVENT, { detail: currentChrome }));
  }

  return currentChrome;
};
