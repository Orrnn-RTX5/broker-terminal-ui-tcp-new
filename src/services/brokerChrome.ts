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

export const applyTerminalWindowTitle = (authenticatedBroker?: Pick<BrokerChromeState, 'brokerId' | 'brokerName'> & BrokerCaptionOptions): string => {
  const brokerName = authenticatedBroker && cleanBrokerCaption(authenticatedBroker);
  const title = authenticatedBroker ? `${getLoginTitle()} - ${brokerName || BROKER_PLACEHOLDER_NAME}` : getLoginTitle();
  if (typeof document !== 'undefined' && document.title !== title) document.title = title;
  if (typeof window !== 'undefined') {
    window.electron?.window?.setTitle?.(title);
    void window.rtx5SetDesktopTitle?.(title).catch(() => undefined);
  }
  return title;
};

type BrokerCaptionScope = { brokerId: string; serverUrl: string };

export function brokerCaptionScopeMatches(committed: BrokerCaptionScope, selected: BrokerCaptionScope): boolean {
  return committed.brokerId === selected.brokerId && committed.serverUrl === selected.serverUrl;
}

/** Guest chrome starts from the deployment selection. WelcomeTerminal publishes picker changes. */
export const applyGuestBrokerChrome = (): BrokerChromeState => {
  const config = getRuntimeBrokerConfiguration();
  return applyBrokerChrome({
    brokerId: config.valid ? config.brokerId : '',
    brokerName: config.valid ? cleanBrokerName(config.brokerName, config.feedBrokerId, config.lookupAlias,
      ...(config.aliases ?? []), ...(config.lookupOnlyHandles ?? [])) : '',
    logoUrl: config.valid ? config.brokerLogoUrl : '',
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
  currentChrome = {
    brokerId: String(input.brokerId || '').trim(),
    brokerName: cleanBrokerCaption(input),
    logoUrl: String(input.logoUrl || '').trim(),
    themeColor: normalizeBrokerThemeColor(input.themeColor),
    ...(input.verifiedName && input.serverUrl ? { verifiedServerUrl: input.serverUrl } : {}),
  };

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
