import { getRuntimeBrokerConfiguration } from '../config/backendTarget.js';
import { BROKER_PLACEHOLDER_NAME, cleanBrokerName, cleanVerifiedBrokerNameForEndpoint, PLATFORM_TITLE } from './brokerNames';
import { normalizeBrokerThemeColor } from './brokerThemeColor';

export const BROKER_CHROME_EVENT = 'rtx:broker-chrome';

export interface BrokerChromeState {
  brokerId: string;
  brokerName: string;
  logoUrl: string;
  themeColor: string;
  verifiedServerUrl?: string;
}

/** Neutral login/desktop title. No vendor string; prefer getLoginTitle(). */
export const DEFAULT_LOGIN_TITLE = PLATFORM_TITLE;
const originalFavicons = new WeakMap<HTMLLinkElement, { href: string; type: string | null }>();

const updateBrokerFavicon = (): void => {
  let favicon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (!favicon) {
    favicon = document.createElement('link');
    favicon.rel = 'icon';
    favicon.setAttribute('href', './favicon.png');
    favicon.type = 'image/png';
    document.head.appendChild(favicon);
  }
  if (!originalFavicons.has(favicon)) {
    originalFavicons.set(favicon, { href: favicon.getAttribute('href') || './favicon.png', type: favicon.getAttribute('type') });
  }
  const original = originalFavicons.get(favicon)!;
  if (favicon.getAttribute('href') !== original.href) favicon.setAttribute('href', original.href);
  if (original.type === null) favicon.removeAttribute('type');
  else favicon.setAttribute('type', original.type);
};

let currentChrome: BrokerChromeState = {
  brokerId: '',
  brokerName: '',
  logoUrl: '',
  themeColor: '',
};

export const getBrokerChrome = (): BrokerChromeState => currentChrome;

/** Platform title used before authentication, including when a broker is preselected. */
export const getLoginTitle = (): string => PLATFORM_TITLE;

/** Keep the document and desktop host in sync at each authentication transition. */
type BrokerCaptionOptions = {
  feedBrokerIds?: readonly (string | null | undefined)[];
  verifiedName?: boolean;
  serverUrl?: string;
  routingIds?: readonly unknown[];
};

function cleanBrokerCaption(input: Partial<BrokerChromeState> & BrokerCaptionOptions): string {
  const routingIds = [...(input.feedBrokerIds ?? []), ...(input.routingIds ?? [])];
  return input.verifiedName && input.brokerId
    ? cleanVerifiedBrokerNameForEndpoint(input.brokerName, input.brokerId, input.serverUrl, input.brokerId, ...routingIds)
    : cleanBrokerName(input.brokerName, input.brokerId, ...routingIds);
}

/** Writes one title string to the document, the Electron window and the WebView2 caption (the desktop title bar). */
export const setTerminalWindowTitle = (title: string): string => {
  if (typeof document !== 'undefined' && document.title !== title) document.title = title;
  if (typeof window !== 'undefined') {
    window.electron?.window?.setTitle?.(title);
    void window.rtx5SetDesktopTitle?.(title).catch(() => undefined);
  }
  return title;
};

export const applyTerminalWindowTitle = (authenticatedBroker?: Pick<BrokerChromeState, 'brokerId' | 'brokerName'> & BrokerCaptionOptions): string => {
  const brokerName = authenticatedBroker && cleanBrokerCaption(authenticatedBroker);
  // A signed-in title is the broker name (or the placeholder) with no platform prefix; logged out it is the platform title.
  const title = authenticatedBroker ? (brokerName || BROKER_PLACEHOLDER_NAME) : getLoginTitle();
  return setTerminalWindowTitle(title);
};

/** Timeframe labels used in the MT5-style title (same map as the header title). */
const TITLE_TIMEFRAME_LABELS: Readonly<Record<string, string>> = {
  '1m': 'M1', '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': 'H1', '4h': 'H4', '1d': 'D1',
};

export interface SignedInWindowTitleInput {
  /** Account login, optionally followed by the account name (the caller decides whether the name is shown). */
  accountLabel: string;
  /** Server display name (HEAD: brokerDisplayName(serverName, brokerName)). Shown only when it differs from the broker. */
  serverName?: string;
  marginMode?: string;
  /** Broker title (HEAD: getWebTerminalTitle()). */
  broker: string;
  symbol: string;
  timeframe: string;
}

/**
 * MT5-style window and tab title for a signed-in session, the HEAD shape:
 * "<account> - [<server> - ]<margin mode> - <broker> - <symbol>,<timeframe>".
 * The server segment and its showServer rule are HEAD's: it is shown when it differs from the broker title.
 */
export const buildSignedInWindowTitle = (input: SignedInWindowTitleInput): string => {
  const server = String(input.serverName ?? '');
  const showServer = Boolean(server) && server.trim().toLowerCase() !== input.broker.trim().toLowerCase();
  const timeframe = TITLE_TIMEFRAME_LABELS[input.timeframe] ?? input.timeframe.toUpperCase();
  return `${input.accountLabel} - ${showServer ? `${server} - ` : ''}${input.marginMode ?? ''} - ${input.broker} - ${input.symbol},${timeframe}`;
};

/**
 * True when a sync with no resolved broker name must keep the verified name already shown for the same broker,
 * so an unresolved sync never clears a name that was verified earlier.
 */
export const keepsVerifiedBrokerName = (brokerId: string, brokerName: string): boolean =>
  !brokerName
  && Boolean(currentChrome.verifiedServerUrl)
  && currentChrome.brokerId === String(brokerId || '').trim();

type BrokerCaptionScope = { brokerId: string; serverUrl: string };

export function brokerCaptionScopeMatches(committed: BrokerCaptionScope, selected: BrokerCaptionScope): boolean {
  return committed.brokerId === selected.brokerId && committed.serverUrl === selected.serverUrl;
}

/** Guest chrome starts from the deployment selection. WelcomeTerminal publishes picker changes. */
export const applyGuestBrokerChrome = (): BrokerChromeState => {
  const config = getRuntimeBrokerConfiguration();
  // HEAD painted the guest logo and theme colour from storage (the configured logo wins when valid).
  const stored = (key: string): string => (typeof localStorage === 'undefined' ? '' : String(localStorage.getItem(key) || '').trim());
  return applyBrokerChrome({
    brokerId: config.valid ? config.brokerId : '',
    brokerName: config.valid ? cleanBrokerName(config.brokerName, config.feedBrokerId, config.lookupAlias,
      ...(config.aliases ?? []), ...(config.lookupOnlyHandles ?? [])) : '',
    logoUrl: (config.valid ? config.brokerLogoUrl : '') || stored('logo_url'),
    themeColor: stored('broker_theme_color'),
    updateLoginTitle: true,
  });
};

/**
 * Paints selected-broker identity onto the desktop chrome. Routing, health,
 * and login stay on the directory server_url — this only updates visuals.
 */
export const applyBrokerChrome = (
  input: Partial<BrokerChromeState> & BrokerCaptionOptions & { updateLoginTitle?: boolean } = {},
): BrokerChromeState => {
  const previousChrome = currentChrome;
  currentChrome = {
    brokerId: String(input.brokerId || '').trim(),
    brokerName: cleanBrokerCaption(input),
    logoUrl: String(input.logoUrl || '').trim(),
    themeColor: normalizeBrokerThemeColor(input.themeColor),
    ...(input.verifiedName && input.serverUrl ? { verifiedServerUrl: input.serverUrl } : {}),
  };

  // Re-applying the same chrome does no DOM work and sends no event, so the epoch and every subscriber stay still.
  const previous = previousChrome;
  // The guest title is applied once: a repeated logout re-applies the same guest chrome without any DOM work or event.
  if ((!input.updateLoginTitle || (typeof document !== 'undefined' && document.title === getLoginTitle()))
    && previous.brokerId === currentChrome.brokerId
    && previous.brokerName === currentChrome.brokerName
    && previous.logoUrl === currentChrome.logoUrl
    && previous.themeColor === currentChrome.themeColor
    && (previous.verifiedServerUrl ?? '') === (currentChrome.verifiedServerUrl ?? '')) {
    return currentChrome;
  }

  if (typeof document === 'undefined') return currentChrome;
  updateBrokerFavicon();

  const root = document.documentElement;
  if (currentChrome.brokerId) root.setAttribute('data-broker-id', currentChrome.brokerId);
  else root.removeAttribute('data-broker-id');

  if (currentChrome.themeColor) root.style.setProperty('--rtx-broker-accent', currentChrome.themeColor);
  else root.style.removeProperty('--rtx-broker-accent');

  if (input.updateLoginTitle) applyTerminalWindowTitle();

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<BrokerChromeState>(BROKER_CHROME_EVENT, { detail: currentChrome }));
  }

  return currentChrome;
};
