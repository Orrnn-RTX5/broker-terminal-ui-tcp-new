import { assertWebTcpLoginRoute, desktopLoginRouteHeaders, desktopPipelineSuspended, getDesktopTcpRoute, retryDesktopRouteStatus, switchDesktopTcpBroker } from '../services/desktopBrokerRouting';
import { useUiTranslation } from '../hooks/useUiTranslation';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { useDesktopStartupReady } from '../startup/useDesktopStartupReady';
import { useSavedLogin } from '../hooks/useSavedLogin';
import { SavedLoginOpenError } from '../services/savedLogins';
import { getAuthenticatedAccountName } from '../utils/accountDisplayName';
import { resolveTradingAccountType } from '../services/tradingAccountType';
/**
 * WelcomeTerminal renders the lightweight pre-authentication webterminal.
 * Authenticated chart, data, and WebSocket modules are loaded separately.
 */

import React, { useCallback, useState, useEffect, useRef } from 'react';
import './WelcomeTerminal.css';
import { normalizeBrokerServerUrl, updateDynamicUrls, toLocalDevProxyUrl } from '../config/api';
import { captureBrokerPasswordRoute } from '../services/brokerPasswordRoute';
import {
    getBackendTarget,
    isConfiguredBrokerEndpoint,
    getRuntimeConfiguredBrokerId,
    getRuntimeBrokerConfiguration,
    isDesktopBackendTarget,
    normalizeBrokerInfoForTarget,
    resolveBrokerBackendUrl,
    resolveBrokerExtApiUrl,
} from '../config/backendTarget.js';
import {
    filterBrokerDirectory,
    firstSelectableBroker,
    formatBrokerDisplayServer,
    getBrokerDirectorySignature,
    getDirectoryBrokerServerUrl,
    isDirectoryBrokerSelectable,
    isBrokerSuspended,
} from '../services/brokerDiscovery';
import { loadAppBrokerDirectory } from '../services/brokerDirectory';
import { useKnownBrokerServerName } from '../services/brokerServerIdentity';
import {
    applyBrokerChrome,
    loadBrokerPresentation,
    mergeBrokerPresentation,
    normalizeBrokerThemeColor,
} from '../services/brokerPresentation';
import { resolveLoginHeroAsset, type LoginHeroAsset } from './welcomeHeroAssets';
import { openAccountFeature } from '../startup/terminalFeatures';
import { TerminalLoadFallback } from '../startup/TerminalLoadFallback';
import {
    WEB_TERMINAL_SSO_BROKER_WAIT_MS,
    WEB_TERMINAL_SSO_FAILURE_MESSAGES,
    WEB_TERMINAL_SSO_PENDING_MESSAGE,
    hasPendingWebTerminalSso,
    isWebTcpTerminal,
    isWebTerminalSsoEnabled,
    resolveWebTerminalSsoStart,
    runWebTerminalSsoExchange,
    takePendingWebTerminalSso,
} from '../startup/webTerminalSso';
import {
    BrokerLogoImage,
    buildBrokerDirectoryLogoUrl,
    isPlaceholderBrokerLogoUrl,
    normalizeSameOriginHttpsUrl,
} from './BrokerLogoImage';
import { formatScreenedLoginHeading, formatScreenedLoginMark } from './loginTitleBrand';
import { BROKER_PLACEHOLDER_NAME, cleanBrokerName, cleanVerifiedBrokerNameForEndpoint, getBrokerCaptionOwnerRoutingIds, getBrokerCaptionRoutingIds, PLATFORM_TITLE } from '../services/brokerDisplayName';
import { getLoginFailureMessage } from '../services/loginFailureMessage';
import { useBrokerRoutingHandleRevision } from '../hooks/useBrokerRoutingHandleRevision';
import {
    beginLoginPerformanceMeasurement,
    markAuthenticationAccepted,
    markAuthenticationRequestStarted,
    markPostAuthenticationPhase,
    scheduleAuthenticatedShellPaintMeasurement,
    waitForLoginFeedbackPaint,
} from '../startup/performanceBudget';
import {
    loadAuthenticatedLoginStoreRuntime,
    preloadLoginTransportRuntime,
} from '../startup/loginRuntime';
import {
    createAuthenticatedSessionHandoff,
    type AuthenticatedSessionHandoff,
} from '../startup/authenticatedSessionHandoff';

const OpenAccountDialog = openAccountFeature.Component;

export interface BrokerServerItem {
    broker_id: string;
    broker_name: string;
    displayName?: string;
    display_server?: string;
    lookup_alias?: string;
    aliases?: string[];
    tcp_addr?: string;
    id?: string | number;
    name?: string;
    server?: string;
    server_ip?: string;
    server_port?: number;
    server_url?: string;
    backend_url?: string;
    market_api_url?: string;
    ws_url?: string;
    feed_url?: string;
    feed_ws_url?: string;
    feed_status_url?: string;
    API_HOST?: string;
    API_HOST_EXT?: string;
    api_host?: string;
    api_host_ext?: string;
    public_backend_url?: string;
    public_ext_api_url?: string;
    web_backend_url?: string;
    web_ext_api_url?: string;
    services_url?: string;
    servicesUrl?: string;
    domain?: string;
    domains?: string[] | string;
    webterminal_domain?: string;
    web_terminal_domain?: string;
    webterminal_url?: string;
    web_terminal_url?: string;
    frontend_domain?: string;
    frontend_url?: string;
    client_domain?: string;
    client_url?: string;
    login_domain?: string;
    login_url?: string;
    admin_domain?: string;
    admin_url?: string;
    manager_domain?: string;
    manager_url?: string;
    logo_url: string;
    theme_color?: string;
    login_hero_url?: string;
    login_hero_mobile_url?: string;
    region?: string;
    [key: string]: unknown;
}

interface WelcomeTerminalProps {
    onLogin: (accountId: string, handoff: AuthenticatedSessionHandoff) => void;
    onPrepareTerminal?: () => Promise<unknown> | void;
    onPreloadTerminalPresentation?: () => Promise<unknown> | void;
}

const RTX5_GREEN = '#80c33f';
const LOGIN_FIELD_BORDER = '#24424a';
const LOGIN_FIELD_FOCUS = '#35d8b2';
const LOGIN_FIELD_FOCUS_SHADOW = '0 0 0 3px rgba(53, 216, 178, 0.12)';
const ACCENT_LOGIN_FIELD_BORDER = '#1d3f68';
const ACCENT_LOGIN_FIELD_FOCUS = '#2f8cff';
const ACCENT_LOGIN_FIELD_FOCUS_SHADOW = '0 0 0 3px rgba(47, 140, 255, 0.16)';
const BROKER_PRESENTATION_CACHE_KEY = 'rtx_broker_presentation_v1';
export const LAST_AUTHENTICATED_BROKER_ID_KEY = 'rtx_last_authenticated_broker_id';

interface BrokerPresentationCache {
    version: 1;
    brokerId: string;
    brokerName: string;
    displayName?: string;
    serverUrl?: string;
    logoUrl: string;
    region?: string;
    healthVerifiedAt?: number;
}

const BROKER_HEALTH_FRESH_MS = 24 * 60 * 60 * 1000;

const readBrokerPresentationCache = (brokerId: string): BrokerPresentationCache | null => {
    if (typeof window === 'undefined' || !brokerId) return null;
    try {
        const parsed = JSON.parse(localStorage.getItem(BROKER_PRESENTATION_CACHE_KEY) || 'null') as Partial<BrokerPresentationCache> | null;
        if (!parsed || parsed.version !== 1 || String(parsed.brokerId || '') !== brokerId) return null;
        const cachedLogoUrl = String(parsed.logoUrl || '').trim();
        return {
            version: 1,
            brokerId,
            brokerName: String(parsed.brokerName || brokerId),
            displayName: typeof parsed.displayName === 'string' ? parsed.displayName : undefined,
            serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : undefined,
            logoUrl: isPlaceholderBrokerLogoUrl(cachedLogoUrl) ? '' : cachedLogoUrl,
            region: parsed.region ? String(parsed.region) : undefined,
            healthVerifiedAt: Number.isFinite(Number(parsed.healthVerifiedAt))
                ? Number(parsed.healthVerifiedAt)
                : undefined,
        };
    } catch {
        return null;
    }
};

const writeBrokerPresentationCache = (broker: BrokerServerItem, healthVerifiedAt?: number): void => {
    if (typeof window === 'undefined' || !broker.broker_id) return;
    try {
        const existing = readBrokerPresentationCache(String(broker.broker_id));
        const rawBrokerLogo = String(broker.logo_url || '').trim();
        const validBrokerLogo = isPlaceholderBrokerLogoUrl(rawBrokerLogo) ? '' : rawBrokerLogo;
        const routingIds = getBrokerCaptionRoutingIds(broker.broker_id, [
            broker.lookup_alias, broker.feed_broker_id, broker.feedBrokerId,
        ]);
        const cached: BrokerPresentationCache = {
            version: 1,
            brokerId: String(broker.broker_id),
            brokerName: String(broker.broker_name || broker.broker_id),
            displayName: cleanVerifiedBrokerNameForEndpoint(broker.displayName, broker.broker_id, broker.server_url, ...routingIds)
                || cleanBrokerName(broker.broker_name, ...routingIds) || BROKER_PLACEHOLDER_NAME,
            serverUrl: getDirectoryBrokerServerUrl(broker),
            logoUrl: validBrokerLogo || existing?.logoUrl || '',
            region: broker.region ? String(broker.region) : undefined,
            healthVerifiedAt: healthVerifiedAt ?? existing?.healthVerifiedAt,
        };
        localStorage.setItem(BROKER_PRESENTATION_CACHE_KEY, JSON.stringify(cached));
    } catch {
        // Storage can be unavailable in hardened browser contexts.
    }
};

const hasFreshBrokerHealth = (brokerId: string): boolean => {
    const verifiedAt = readBrokerPresentationCache(brokerId)?.healthVerifiedAt;
    return typeof verifiedAt === 'number' && Date.now() - verifiedAt <= BROKER_HEALTH_FRESH_MS;
};

const buildDesktopBrokerPreview = (
    configuredRuntimeBroker: BrokerServerItem | null,
): BrokerServerItem | null => {
    if (typeof window === 'undefined') return configuredRuntimeBroker;

    const savedBrokerId = String(
        localStorage.getItem('broker_id') || localStorage.getItem('rtx_broker_id') || '',
    ).trim();
    const lastAuthenticatedBrokerId = String(
        localStorage.getItem(LAST_AUTHENTICATED_BROKER_ID_KEY) || '',
    ).trim();
    if (!savedBrokerId || savedBrokerId !== lastAuthenticatedBrokerId) return configuredRuntimeBroker;

    const cachedPresentation = readBrokerPresentationCache(savedBrokerId);
    const configuredBroker = configuredRuntimeBroker?.broker_id === savedBrokerId
        ? configuredRuntimeBroker
        : null;
    const savedEndpoint = getDirectoryBrokerServerUrl({
        server_url: localStorage.getItem('server_url') || localStorage.getItem('backend_url') || configuredBroker?.server_url,
    });
    const configuredEndpoint = getDirectoryBrokerServerUrl(configuredBroker);
    const configuration = getRuntimeBrokerConfiguration();
    const configuredDisplayName = configuredEndpoint && configuredEndpoint === savedEndpoint
        ? configuration.explicitBrokerName : undefined;
    const cachedDisplayName = savedEndpoint && savedEndpoint === getDirectoryBrokerServerUrl({
        server_url: cachedPresentation?.serverUrl,
    }) ? cachedPresentation?.displayName : undefined;
    const routingIds = getBrokerCaptionRoutingIds(savedBrokerId, [
        configuredBroker?.lookup_alias, configuredBroker?.feed_broker_id, configuredBroker?.feedBrokerId,
    ], configuration);
    const rawStoredLogoUrl = String(localStorage.getItem('logo_url') || '').trim();
    const validStoredLogoUrl = isPlaceholderBrokerLogoUrl(rawStoredLogoUrl) ? '' : rawStoredLogoUrl;
    const rawConfiguredLogoUrl = String(configuredBroker?.logo_url || '').trim();
    const validConfiguredLogoUrl = isPlaceholderBrokerLogoUrl(rawConfiguredLogoUrl) ? '' : rawConfiguredLogoUrl;
    return {
        ...(configuredBroker || {}),
        broker_id: savedBrokerId,
        broker_name: cachedPresentation?.brokerName
            || String(localStorage.getItem('broker_name') || '').trim()
            || configuredBroker?.broker_name
            || savedBrokerId,
        displayName: cleanVerifiedBrokerNameForEndpoint(configuredDisplayName, savedBrokerId, savedEndpoint, ...routingIds)
            || cleanVerifiedBrokerNameForEndpoint(cachedDisplayName, savedBrokerId, savedEndpoint, ...routingIds),
        server: savedBrokerId,
        server_url: configuredBroker?.server_url || '',
        logo_url: normalizeSameOriginHttpsUrl(
            cachedPresentation?.logoUrl
            || validStoredLogoUrl
            || validConfiguredLogoUrl
            || buildBrokerDirectoryLogoUrl(savedBrokerId),
        ),
        region: cachedPresentation?.region || configuredBroker?.region,
        theme_color: normalizeBrokerThemeColor(localStorage.getItem('broker_theme_color'))
            || configuredBroker?.theme_color,
    };
};

type LoginIconName = 'arrow-right' | 'check' | 'chevron-down' | 'copy' | 'eye' | 'eye-off' | 'lock' | 'maximize' | 'minus' | 'user' | 'x';

const LoginIcon = ({
    name,
    size = 18,
    strokeWidth = 1.8,
    className,
}: {
    name: LoginIconName;
    size?: number;
    strokeWidth?: number;
    className?: string;
}) => {
    const paths: Record<LoginIconName, React.ReactNode> = {
        'arrow-right': <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
        check: <path d="M20 6 9 17l-5-5" />,
        'chevron-down': <path d="m6 9 6 6 6-6" />,
        copy: <><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>,
        eye: <><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.5" /></>,
        'eye-off': <><path d="m3 3 18 18" /><path d="M10.6 6.2A10.8 10.8 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3 3.8" /><path d="M6.2 6.2A17 17 0 0 0 2 12s3.5 6 10 6c1 0 1.9-.1 2.7-.4" /></>,
        lock: <><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
        maximize: <><path d="M8 3H3v5" /><path d="m3 3 6 6" /><path d="M16 21h5v-5" /><path d="m21 21-6-6" /></>,
        minus: <path d="M5 12h14" />,
        user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
        x: <><path d="M6 6l12 12" /><path d="M18 6 6 18" /></>,
    };

    return (
        <svg
            aria-hidden="true"
            className={className}
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            {paths[name]}
        </svg>
    );
};
type LoginHeroFit = NonNullable<LoginHeroAsset['fit']>;
type LoginHeroImageStyle = React.CSSProperties & {
    '--rtx-login-hero-fit': LoginHeroFit;
    '--rtx-login-hero-position': string;
    '--rtx-login-hero-mobile-fit': LoginHeroFit;
    '--rtx-login-hero-mobile-position': string;
};
type LoginOverlayStyle = React.CSSProperties & {
    '--rtx-broker-accent': string;
};
const RUNTIME_BROKER_URL_FIELDS = [
    'API_HOST',
    'API_HOST_EXT',
    'api_host',
    'api_host_ext',
    'public_backend_url',
    'public_ext_api_url',
    'web_backend_url',
    'web_ext_api_url',
    'services_url',
    'servicesUrl',
    'backend_url',
    'market_api_url',
    'server_url',
] as const satisfies readonly (keyof BrokerServerItem)[];

const BROKER_IDENTITY_DOMAIN_FIELDS = [
    'domain',
    'domains',
    'webterminal_domain',
    'web_terminal_domain',
    'webterminal_url',
    'web_terminal_url',
    'frontend_domain',
    'frontend_url',
    'client_domain',
    'client_url',
    'login_domain',
    'login_url',
    'admin_domain',
    'admin_url',
    'manager_domain',
    'manager_url',
] as const satisfies readonly (keyof BrokerServerItem)[];

const normalizeComparableRuntimeUrl = (value: unknown): string => {
    const normalized = normalizeBrokerServerUrl(String(value || '').trim()).replace(/\/+$/, '');
    if (!normalized) return '';

    try {
        const parsed = new URL(normalized);
        parsed.pathname = '';
        parsed.search = '';
        parsed.hash = '';
        return parsed.toString().replace(/\/+$/, '').toLowerCase();
    } catch {
        return normalized.toLowerCase();
    }
};

const getBrokerRuntimeUrls = (broker: BrokerServerItem): string[] =>
    RUNTIME_BROKER_URL_FIELDS
        .map(field => normalizeComparableRuntimeUrl(broker[field]))
        .filter((value): value is string => Boolean(value));

// eslint-disable-next-line react-refresh/only-export-components -- shared broker runtime lookup helper co-located with WelcomeTerminal for direct imports and tests
export const findBrokerForRuntimeTarget = (brokers: BrokerServerItem[]): BrokerServerItem | undefined => {
    const runtimeTarget = normalizeComparableRuntimeUrl(getBackendTarget());
    if (!runtimeTarget) return undefined;

    return brokers.find(broker => getBrokerRuntimeUrls(broker).includes(runtimeTarget));
};

const normalizeComparableHostname = (value: unknown): string => {
    const raw = String(value || '').trim().toLowerCase();
    if (!raw) return '';

    const candidate = raw.startsWith('//') || /^[a-z][a-z\d+.-]*:\/\//i.test(raw)
        ? raw
        : `https://${raw}`;

    try {
        return new URL(candidate).hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
        return raw
            .replace(/^[a-z][a-z\d+.-]*:\/\//i, '')
            .replace(/^\/+/, '')
            .split(/[/?#:]/)[0]
            .replace(/^www\./i, '')
            .toLowerCase();
    }
};

const normalizeIdentityHostnames = (value: unknown): string[] => {
    if (Array.isArray(value)) {
        return value.flatMap(item => normalizeIdentityHostnames(item));
    }

    return String(value || '')
        .split(',')
        .map(item => normalizeComparableHostname(item))
        .filter((item): item is string => Boolean(item));
};

const getBrokerIdentityHostnames = (broker: BrokerServerItem): string[] =>
    BROKER_IDENTITY_DOMAIN_FIELDS
        .flatMap(field => normalizeIdentityHostnames(broker[field]));

const getRuntimeHostname = (): string => {
    if (typeof window === 'undefined') return '';
    return normalizeComparableHostname(window.location?.hostname || '');
};

// eslint-disable-next-line react-refresh/only-export-components -- shared broker domain lookup helper co-located with WelcomeTerminal for direct imports and tests
export const findBrokerForRuntimeDomain = (
    brokers: BrokerServerItem[],
    runtimeHostname = getRuntimeHostname()
): BrokerServerItem | undefined => {
    const hostname = normalizeComparableHostname(runtimeHostname);
    if (!hostname) return undefined;

    return brokers.find(broker => getBrokerIdentityHostnames(broker).includes(hostname));
};

// eslint-disable-next-line react-refresh/only-export-components -- shared web runtime broker lookup helper co-located with WelcomeTerminal for direct imports and tests
export const findBrokerForWebRuntime = (
    brokers: BrokerServerItem[],
    runtimeHostname = getRuntimeHostname()
): BrokerServerItem | undefined => {
    if (!isDesktopBackendTarget()) {
        const configuration = getRuntimeBrokerConfiguration();
        if (!configuration.valid) return undefined;
        return brokers.find(broker => broker.broker_id === configuration.brokerId);
    }
    return findBrokerForRuntimeTarget(brokers) || findBrokerForRuntimeDomain(brokers, runtimeHostname);
};

const normalizeLegacyBrokerLookup = (value: unknown): string => {
    const raw = String(value ?? '').trim().replace(/\/+$/, '');
    try {
        // URL hosts are case-insensitive; paths remain case-sensitive.
        return new URL(raw).toString().replace(/\/+$/, '');
    } catch {
        return raw.toLowerCase();
    }
};

const findBrokerForLookup = (
    brokers: BrokerServerItem[],
    value: string | number | null | undefined,
): BrokerServerItem | undefined => {
    const lookup = String(value ?? '').trim();
    if (!lookup) return undefined;
    const exactBroker = brokers.find(broker => String(broker.broker_id ?? '').trim() === lookup);
    if (exactBroker) return exactBroker;

    // Preserve old saved server handles/URLs only when they identify one row.
    // A shared gateway cannot identify a registered broker or restore its login.
    const legacyLookup = normalizeLegacyBrokerLookup(lookup);
    const legacyMatches = brokers.filter(broker => [broker.server, broker.server_url]
        .some(candidate => candidate && normalizeLegacyBrokerLookup(candidate) === legacyLookup));
    return legacyMatches.length === 1 ? legacyMatches[0] : undefined;
};

const isLoopbackDirectoryBroker = (broker: BrokerServerItem): boolean => {
    const serverUrl = getDirectoryBrokerServerUrl(broker);
    if (!serverUrl) return false;

    try {
        const hostname = new URL(serverUrl).hostname.toLowerCase();
        return hostname === 'localhost'
            || hostname.endsWith('.localhost')
            || hostname === '::1'
            || hostname.startsWith('127.')
            || hostname.endsWith('.local')
            || hostname.endsWith('.local.test');
    } catch {
        return false;
    }
};

// eslint-disable-next-line react-refresh/only-export-components -- shared configured broker builder co-located with WelcomeTerminal for direct imports and tests
export const buildConfiguredRuntimeBroker = (): BrokerServerItem | undefined => {
    const configuration = getRuntimeBrokerConfiguration();
    const brokerId = String(getRuntimeConfiguredBrokerId() || '').trim();
    const backendUrl = String(getBackendTarget() || '').trim();
    if (!configuration.valid || !brokerId || !backendUrl) return undefined;
    const cachedPresentation = readBrokerPresentationCache(brokerId);
    const configuredBrokerName = configuration.brokerName || configuration.defaultMt5Server;
    const storedBrokerId = typeof window === 'undefined'
        ? ''
        : String(localStorage.getItem('broker_id') || localStorage.getItem('rtx_broker_id') || '').trim();
    const rawStoredLogoUrl = typeof window !== 'undefined' && storedBrokerId === brokerId
        ? String(localStorage.getItem('logo_url') || '').trim()
        : '';
    const storedLogoUrl = isPlaceholderBrokerLogoUrl(rawStoredLogoUrl) ? '' : rawStoredLogoUrl;

    return {
        broker_id: brokerId,
        broker_name: configuredBrokerName || cachedPresentation?.brokerName || brokerId,
        server: configuration.defaultMt5Server,
        ...(configuration.lookupAlias ? { lookup_alias: configuration.lookupAlias } : {}),
        server_url: backendUrl,
        backend_url: backendUrl,
        market_api_url: backendUrl,
        logo_url: normalizeSameOriginHttpsUrl(
            configuration.brokerLogoUrl
            || buildBrokerDirectoryLogoUrl(brokerId)
            || buildBrokerDirectoryLogoUrl(brokerId, backendUrl)
            || cachedPresentation?.logoUrl
            || storedLogoUrl,
        ),
        region: cachedPresentation?.region,
    };
};

// eslint-disable-next-line react-refresh/only-export-components -- shared broker discovery selector co-located with WelcomeTerminal and imported by LoginDialog
export const pickDiscoveryBroker = (
    brokers: BrokerServerItem[],
    options: {
        isDesktopBrokerSelection?: boolean;
        savedBrokerId?: string | null;
        lastAuthenticatedBrokerId?: string | null;
    } = {}
): BrokerServerItem | undefined => {
    const isDesktop = Boolean(options.isDesktopBrokerSelection);
    if (!isDesktop && !getRuntimeBrokerConfiguration().valid) return undefined;
    if (isDesktop) brokers = brokers.filter(isDirectoryBrokerSelectable);
    const savedBroker = findBrokerForLookup(brokers, options.savedBrokerId);
    const authenticatedSavedBroker = savedBroker
        && findBrokerForLookup(brokers, options.lastAuthenticatedBrokerId) === savedBroker
        ? savedBroker
        : undefined;
    const configuredBrokerId = getRuntimeConfiguredBrokerId();
    const configuredBroker = isDesktop
        ? findBrokerForLookup(brokers, configuredBrokerId)
        : brokers.find(broker => broker.broker_id === configuredBrokerId);
    const configuredRuntimeBroker = buildConfiguredRuntimeBroker();

    // A browser deployment owns its broker. A login saved on this same local
    // origin must not replace a newly configured broker when discovery loads.
    // Desktop deliberately keeps its user-selected, authenticated broker.
    // Suspended brokers stay visible in the directory but are never auto-picked.
    const activeAuthenticatedSavedBroker = isBrokerSuspended(authenticatedSavedBroker) ? undefined : authenticatedSavedBroker;
    const activeConfiguredBroker = isBrokerSuspended(configuredBroker) ? undefined : configuredBroker;
    const selectableBroker = firstSelectableBroker(brokers);
    // Shared directories can include local development fixtures. Keep them in
    // the desktop menu, but do not make a loopback endpoint the first launch
    // target when a real broker is available. A deliberately saved/configured
    // local broker remains respected above.
    const desktopDefaultBroker = brokers.find(broker => !isLoopbackDirectoryBroker(broker)) || selectableBroker;
    return isDesktop
        ? activeAuthenticatedSavedBroker || activeConfiguredBroker || desktopDefaultBroker
        : activeConfiguredBroker || configuredRuntimeBroker;
};

const isAbortError = (err: unknown): boolean =>
    err instanceof DOMException
        ? err.name === 'AbortError'
        : Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError');

const getBrokerInputLabel = (broker: BrokerServerItem | null | undefined): string => {
    if (!broker) return '';
    const name = String(broker.broker_name || '').trim();
    const tcpAddr = String(broker.tcp_addr || '').trim();
    return tcpAddr && name ? `${name} (${tcpAddr})` : name;
};

const getBrokerVisibleServerLabel = (name: string, tcpAddr: string | undefined, routingIds: unknown[]): string =>
    tcpAddr ? cleanBrokerName(`${name} (${tcpAddr})`, ...routingIds) || name : name;

const schedulePostLoginBookkeeping = (task: () => void): void => {
    const run = () => {
        try {
            task();
        } catch {
            console.warn('[WelcomeTerminal] Deferred login bookkeeping failed.');
        }
    };

    if (typeof window.requestAnimationFrame === 'function' && document.visibilityState === 'visible') {
        window.requestAnimationFrame(() => window.setTimeout(run, 0));
        return;
    }

    window.setTimeout(run, 0);
};

export function WelcomeTerminal({
    onLogin,
    onPrepareTerminal,
    onPreloadTerminalPresentation,
}: WelcomeTerminalProps) {
    const tr = useUiTranslation();
    useBrokerRoutingHandleRevision();
    // Re-render broker labels when the broker-published server name arrives
    // (it replaces the build fallback label of the configured broker).
    useKnownBrokerServerName();
    useDesktopStartupReady();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [initialUsername] = useState(() => localStorage.getItem('rtx_saved_username') || '');
    const [showPassword, setShowPassword] = useState(false);
    const [rememberMe, setRememberMe] = useState(() => Boolean(localStorage.getItem('rtx_saved_username')));

    const isDesktopBrokerSelection = isDesktopBackendTarget();
    const [ssoState, setSsoState] = useState<'pending' | 'failed' | 'idle'>(() => (
        hasPendingWebTerminalSso() && isWebTerminalSsoEnabled(isDesktopBrokerSelection) ? 'pending' : 'idle'
    ));
    const ssoStateRef = useRef(ssoState);
    useEffect(() => { ssoStateRef.current = ssoState; }, [ssoState]);
    // The desktop app opens on this login screen, so a new user needs a way to
    // create a demo account here. It reuses the File > Open an Account dialog.
    const [openAccountOpen, setOpenAccountOpen] = useState(false);
    const [configuredRuntimeBroker] = useState<BrokerServerItem | null>(() => {
        const broker = buildConfiguredRuntimeBroker();
        if (!broker) return null;
        const normalizedBroker = normalizeBrokerInfoForTarget(broker) as BrokerServerItem;
        return {
            ...broker,
            ...normalizedBroker,
            server_url: resolveBrokerBackendUrl(normalizedBroker),
        };
    });
    const [startupBroker] = useState<BrokerServerItem | null>(() => (
        isDesktopBrokerSelection
            ? buildDesktopBrokerPreview(configuredRuntimeBroker)
            : configuredRuntimeBroker
    ));
    const [brokerList, setBrokerList] = useState<BrokerServerItem[]>(() => (
        !isDesktopBrokerSelection && configuredRuntimeBroker ? [configuredRuntimeBroker] : []
    ));
    const brokerListRef = useRef<BrokerServerItem[]>(brokerList);
    const updateBrokerList = useCallback((rows: BrokerServerItem[]) => {
        brokerListRef.current = rows;
        setBrokerList(rows);
    }, []);
    const [selectedBroker, setSelectedBroker] = useState<BrokerServerItem | null>(startupBroker);
    const credentialBroker = ssoState === 'pending' ? configuredRuntimeBroker || selectedBroker : selectedBroker;
    const autofillRoute = credentialBroker ? captureBrokerPasswordRoute(
        credentialBroker.broker_id,
        isDesktopBrokerSelection ? credentialBroker.server_url! : resolveBrokerExtApiUrl(credentialBroker),
        credentialBroker.tcp_addr,
    ) : null;
    const { login: username, password, setLogin: setUsername, setPassword, savePassword, setSavePassword, available: passwordSavingAvailable, restoring, storageError, needsPasswordReentry, preparePasswordPersistence, captureCredentialGuard } = useSavedLogin(
        true,
        ssoState === 'idle' ? initialUsername : '',
        autofillRoute?.scope ?? null,
        { isScopeCurrent: autofillRoute?.isScopeCurrent, restoreSavedCredentials: ssoState === 'idle' },
    );
    const { copied: passwordCopied, copy: copyPassword, reset: resetPasswordCopy } = useCopyFeedback();
    useEffect(() => {
        if (!password) resetPasswordCopy();
    }, [password, resetPasswordCopy]);
    const selectedBrokerRef = useRef(selectedBroker);
    const userSelectedBrokerRef = useRef<BrokerServerItem | null>(null);
    const [searchQuery, setSearchQuery] = useState(getBrokerInputLabel(startupBroker));
    const [maskedSearchEdit, setMaskedSearchEdit] = useState<{
        query: string;
        displayPrefix: string;
        queryPrefix: string;
    } | null>(null);
    const brokerInputEditStartRef = useRef<number | null>(null);
    const trackBrokerInput = useCallback((input: HTMLInputElement | null) => {
        if (!input) return;
        // Read the selection before an edit changes the value and moves its caret.
        const recordEdit = (event: InputEvent) => {
            const start = input.selectionStart;
            brokerInputEditStartRef.current = start !== null && start === input.selectionEnd
                && event.inputType === 'deleteContentBackward' ? start - 1 : start;
        };
        input.addEventListener('beforeinput', recordEdit);
        return () => input.removeEventListener('beforeinput', recordEdit);
    }, []);
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [healthStatus, setHealthStatus] = useState<'checking' | 'online' | 'offline' | null>(() => {
        if (isDesktopBrokerSelection || !configuredRuntimeBroker) return null;
        return hasFreshBrokerHealth(configuredRuntimeBroker.broker_id) ? 'online' : 'checking';
    });
    const [brokerListStatus, setBrokerListStatus] = useState<'loading' | 'ready' | 'error'>(() => (
        !isDesktopBrokerSelection && configuredRuntimeBroker ? 'ready' : 'loading'
    ));
    const [directoryAttempt, setDirectoryAttempt] = useState(0);
    const lastSeenTcpKeyRef = useRef('');
    const healthAbortRef = useRef<AbortController | null>(null);
    const presentationAbortRef = useRef<AbortController | null>(null);
    const verifiedBrokerTargetRef = useRef('');
    const submittingRef = useRef(false);
    const passwordInputRef = useRef<HTMLInputElement>(null);
    const dropdownRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        localStorage.removeItem('rtx_saved_password');
    }, []);

    // Re-sync broker directory whenever user changes server endpoint via the access-server dialog
    useEffect(() => {
        const onTcpStatus = (event: Event) => {
            const detail = (event as CustomEvent<{ target_tcp?: string; broker_id?: string; broker_name?: string; connected?: boolean }>).detail;
            if (!detail) return;
            const endpointKey = `${detail.broker_id || ''}|${detail.target_tcp || ''}`;
            const prevKey = lastSeenTcpKeyRef.current;
            lastSeenTcpKeyRef.current = endpointKey;
            if (isDesktopBrokerSelection && userSelectedBrokerRef.current) return;
            if (!prevKey || prevKey === endpointKey) return;
            const current = selectedBrokerRef.current;
            if (current && (
                (detail.broker_id && String(current.broker_id) === String(detail.broker_id))
                || (detail.target_tcp && String(current.tcp_addr || '') === String(detail.target_tcp))
            )) {
                return;
            }
            setDirectoryAttempt(a => a + 1);
        };
        window.addEventListener('rtx5-tcp-status', onTcpStatus);
        return () => window.removeEventListener('rtx5-tcp-status', onTcpStatus);
    }, [isDesktopBrokerSelection]);

    useEffect(() => {
        let cancelled = false;
        let firstFrameId = 0;
        let paintedFrameId = 0;
        let timeoutId: number | undefined;
        let idleId: number | undefined;
        const idleWindow = window as Window & {
            requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
            cancelIdleCallback?: (handle: number) => void;
        };

        const warmLoginPath = () => {
            if (cancelled) return;
            void preloadLoginTransportRuntime().catch(() => undefined);
            // Fetch and evaluate the authenticated viewport only after the real
            // login form has painted and the browser reports idle time. This
            // keeps first paint light while removing the large App-module wait
            // from the eventual successful-login critical path.
            try {
                void Promise.resolve(onPrepareTerminal?.()).catch(() => undefined);
                void Promise.resolve(onPreloadTerminalPresentation?.()).catch(() => undefined);
            } catch {
                // Warmup is best-effort; submit retains the retryable load path.
            }
        };

        // Present the real React form for a full frame before submit-only code
        // is eligible for idle evaluation. This keeps both the static-shell FCP
        // and the interactive form's first paint free of the transport graph.
        firstFrameId = window.requestAnimationFrame(() => {
            paintedFrameId = window.requestAnimationFrame(() => {
                if (cancelled) return;
                if (typeof idleWindow.requestIdleCallback === 'function') {
                    idleId = idleWindow.requestIdleCallback(warmLoginPath, { timeout: 1_500 });
                    return;
                }
                timeoutId = window.setTimeout(warmLoginPath, 0);
            });
        });

        return () => {
            cancelled = true;
            window.cancelAnimationFrame(firstFrameId);
            window.cancelAnimationFrame(paintedFrameId);
            if (timeoutId !== undefined) window.clearTimeout(timeoutId);
            if (idleId !== undefined) idleWindow.cancelIdleCallback?.(idleId);
        };
    }, [onPrepareTerminal, onPreloadTerminalPresentation]);

    useEffect(() => () => {
        healthAbortRef.current?.abort();
        presentationAbortRef.current?.abort();
    }, []);

    const warmLoginTransport = useCallback(() => {
        void preloadLoginTransportRuntime().catch(() => undefined);
    }, []);

    const warmLoginPath = useCallback(() => {
        warmLoginTransport();
        try {
            void Promise.resolve(onPrepareTerminal?.()).catch(() => undefined);
            void Promise.resolve(onPreloadTerminalPresentation?.()).catch(() => undefined);
        } catch {
            // Submit retries any warmup that did not complete.
        }
    }, [onPrepareTerminal, onPreloadTerminalPresentation, warmLoginTransport]);

    const runHealthCheck = useCallback(async (serverUrl: string, broker: BrokerServerItem) => {
        healthAbortRef.current?.abort();
        const controller = new AbortController();
        healthAbortRef.current = controller;

        verifiedBrokerTargetRef.current = '';
        if (isDesktopBrokerSelection || !hasFreshBrokerHealth(broker.broker_id)) {
            setHealthStatus('checking');
        }

        const timeoutId = setTimeout(() => {
            if (healthAbortRef.current !== controller || controller.signal.aborted) return;
            setHealthStatus('offline');
            controller.abort();
        }, 8000);

        try {
            if (isDesktopBrokerSelection && desktopPipelineSuspended() && !await retryDesktopRouteStatus()) {
                throw new Error('The desktop broker route could not be verified.');
            }
            if (controller.signal.aborted) return;
            const cleanUrl = normalizeBrokerServerUrl(serverUrl).replace(/\/$/, '');
            const healthPath = isDesktopBrokerSelection ? '/health' : '/api/v2/time';
            const healthUrl = `${cleanUrl}${healthPath}`;
            if (!isConfiguredBrokerEndpoint(healthUrl)) throw new Error('Broker health URL does not match this deployment.');
            const response = await fetch(toLocalDevProxyUrl(healthUrl), {
                signal: controller.signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
                headers: isDesktopBrokerSelection ? desktopLoginRouteHeaders(broker.tcp_addr, healthUrl, broker.broker_id) : undefined,
            });
            if (healthAbortRef.current !== controller || controller.signal.aborted) return;
            setHealthStatus(response.ok ? 'online' : 'offline');
            if (response.ok) {
                verifiedBrokerTargetRef.current = `${broker.broker_id}|${cleanUrl}`;
                const currentBroker = selectedBrokerRef.current;
                const presentationBroker = currentBroker?.broker_id === broker.broker_id
                    && currentBroker.server_url === broker.server_url ? currentBroker : broker;
                writeBrokerPresentationCache(presentationBroker, Date.now());
            }
        } catch (err: unknown) {
            if (healthAbortRef.current === controller && !isAbortError(err)) {
                setHealthStatus('offline');
            }
        } finally {
            clearTimeout(timeoutId);
        }
    }, [isDesktopBrokerSelection]);

    const hydrateBrokerPresentation = useCallback(async (broker: BrokerServerItem, serverUrl: string) => {
        presentationAbortRef.current?.abort();
        const controller = new AbortController();
        presentationAbortRef.current = controller;
        const timeoutId = setTimeout(() => controller.abort(), 5_000);

        try {
            const presentation = await loadBrokerPresentation({
                broker_id: broker.broker_id,
                server_url: serverUrl,
            }, controller.signal);
            if (!presentation || controller.signal.aborted || presentationAbortRef.current !== controller) return;

            const currentBroker = selectedBrokerRef.current;
            if (!currentBroker || currentBroker.broker_id !== broker.broker_id || currentBroker.server_url !== serverUrl) return;

            const presentationBroker = mergeBrokerPresentation(currentBroker, presentation) as BrokerServerItem;
            if (presentationBroker === currentBroker) return;

            selectedBrokerRef.current = presentationBroker;
            setSelectedBroker(presentationBroker);
            setSearchQuery(current => (
                current === currentBroker.broker_name
                || current === getBrokerInputLabel(currentBroker)
                || current === presentationBroker.broker_name
                || current === getBrokerInputLabel(presentationBroker)
                    ? getBrokerInputLabel(presentationBroker)
                    : current
            ));
            writeBrokerPresentationCache(presentationBroker);
        } catch {
            // The directory logo/name remain usable when an older broker does
            // not expose the optional branding endpoint.
        } finally {
            clearTimeout(timeoutId);
        }
    }, []);

    const applySelectedBroker = useCallback((broker: BrokerServerItem) => {
        const normalizedBroker = normalizeBrokerInfoForTarget(broker) as BrokerServerItem;
        const serverUrl = isDesktopBrokerSelection ? getDirectoryBrokerServerUrl(broker) : resolveBrokerBackendUrl(normalizedBroker);
        const displayServer = formatBrokerDisplayServer(broker) || normalizedBroker.display_server || broker.broker_name;
        const nextBroker: BrokerServerItem = {
            ...broker,
            ...normalizedBroker,
            broker_name: broker.broker_name || normalizedBroker.broker_name,
            displayName: undefined,
            display_server: displayServer,
            server_url: serverUrl,
            ...(isDesktopBrokerSelection ? { backend_url: serverUrl, market_api_url: serverUrl } : {}),
        };
        if (ssoStateRef.current !== 'pending' && isDesktopBrokerSelection && selectedBrokerRef.current?.server_url && (selectedBrokerRef.current?.broker_id !== broker.broker_id || selectedBrokerRef.current?.server_url !== serverUrl)) {
            setPassword('');
        }
        selectedBrokerRef.current = nextBroker;
        setSelectedBroker(nextBroker);
        setSearchQuery(getBrokerInputLabel(nextBroker));
        writeBrokerPresentationCache(nextBroker);
        const healthTargetUrl = isDesktopBrokerSelection ? serverUrl : resolveBrokerExtApiUrl(normalizedBroker);
        void runHealthCheck(healthTargetUrl, nextBroker);
        if (serverUrl) {
            void hydrateBrokerPresentation(nextBroker, serverUrl);
        }
    }, [hydrateBrokerPresentation, isDesktopBrokerSelection, runHealthCheck, setPassword]);

    const handleSelectBroker = (broker: BrokerServerItem) => {
        if (!isDesktopBrokerSelection || submittingRef.current || !isDirectoryBrokerSelectable(broker)) return;
        userSelectedBrokerRef.current = broker;
        applySelectedBroker(broker);
        setError(null);
        setDropdownOpen(false);
    };

    const refreshDesktopBrokerDirectory = useCallback(() => {
        if (!isDesktopBrokerSelection) return;
        setDropdownOpen(true);
        void loadAppBrokerDirectory({ forceRefresh: true, desktop: true })
            .then(rows => {
                const data = rows as BrokerServerItem[];
                if (Array.isArray(data) && data.length > 0) {
                    if (getBrokerDirectorySignature(data) !== getBrokerDirectorySignature(brokerListRef.current)) {
                        updateBrokerList(data);
                    }
                    setBrokerListStatus('ready');
                }
            })
            .catch(() => undefined);
    }, [isDesktopBrokerSelection, updateBrokerList]);

    useEffect(() => {
        let isMounted = true;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- resets broker directory status to loading when retrying or re-syncing on endpoint change
        if (isDesktopBrokerSelection || !configuredRuntimeBroker) setBrokerListStatus('loading');

        // Sign-in always verifies the current directory; account tools can then
        // reuse this successful response instead of repeating the network wait.
        const discoveryBaseUrl = getRuntimeBrokerConfiguration().discoveryBaseUrl;
        const directoryRequest = !isDesktopBrokerSelection && !discoveryBaseUrl
            ? Promise.resolve(configuredRuntimeBroker ? [configuredRuntimeBroker] : [])
            : loadAppBrokerDirectory({ forceRefresh: true, desktop: isDesktopBrokerSelection });
        directoryRequest
            .then(rows => rows as BrokerServerItem[])
            .then((data) => {
                if (!isMounted) return;
                updateBrokerList(data);
                setBrokerListStatus('ready');

                const tcpStatus = (window as unknown as { __RTX5_TCP_STATUS__?: { broker_id?: string; target_tcp?: string } }).__RTX5_TCP_STATUS__;
                const ssoRouteId = ssoStateRef.current === 'pending' && !configuredRuntimeBroker && isWebTcpTerminal()
                    ? getDesktopTcpRoute().brokerId
                    : '';
                const ssoDiscoveryBroker = ssoRouteId
                    ? data.find(item => item.broker_id === ssoRouteId && isDirectoryBrokerSelectable(item))
                    : undefined;
                const activeTcpBroker = isDesktopBrokerSelection && tcpStatus
                    ? data.find(item => isDirectoryBrokerSelectable(item) && (
                        (tcpStatus.broker_id && item.broker_id === tcpStatus.broker_id)
                        || (tcpStatus.target_tcp && item.tcp_addr === tcpStatus.target_tcp)
                    ))
                    : undefined;
                const userSelected = isDesktopBrokerSelection && userSelectedBrokerRef.current
                    ? data.find(item => item.broker_id === userSelectedBrokerRef.current?.broker_id && isDirectoryBrokerSelectable(item))
                    : undefined;
                const savedBrokerId = localStorage.getItem('broker_id') || localStorage.getItem('rtx_broker_id');
                const selectedDiscoveryBroker = userSelected || ssoDiscoveryBroker || activeTcpBroker || pickDiscoveryBroker(data, {
                    isDesktopBrokerSelection,
                    savedBrokerId,
                    lastAuthenticatedBrokerId: localStorage.getItem(LAST_AUTHENTICATED_BROKER_ID_KEY),
                });

                if (selectedDiscoveryBroker) {
                    applySelectedBroker(selectedDiscoveryBroker);
                } else if (!isDesktopBrokerSelection && configuredRuntimeBroker) {
                    applySelectedBroker(configuredRuntimeBroker);
                } else if (isDesktopBrokerSelection) {
                    selectedBrokerRef.current = null;
                    setSelectedBroker(null);
                    setSearchQuery('');
                    setHealthStatus(null);
                    verifiedBrokerTargetRef.current = '';
                }
            })
            .catch(err => {
                if (!isMounted) return;
                if (!isDesktopBrokerSelection && configuredRuntimeBroker) {
                    updateBrokerList([configuredRuntimeBroker]);
                    setBrokerListStatus('ready');
                    applySelectedBroker(configuredRuntimeBroker);
                    return;
                }
                console.error('[WelcomeTerminal] Failed to fetch broker servers:', err);
                setBrokerListStatus('error');
                setHealthStatus('offline');
            });

        return () => {
            isMounted = false;
        };
    }, [applySelectedBroker, configuredRuntimeBroker, isDesktopBrokerSelection, directoryAttempt, updateBrokerList]);

    useEffect(() => {
        applyBrokerChrome({
            brokerId: selectedBroker?.broker_id,
            brokerName: selectedBroker?.displayName || selectedBroker?.broker_name,
            verifiedName: Boolean(selectedBroker?.displayName),
            serverUrl: selectedBroker?.server_url,
            logoUrl: selectedBroker?.logo_url,
            themeColor: normalizeBrokerThemeColor(selectedBroker?.theme_color),
            updateLoginTitle: true,
        });
    }, [selectedBroker]);

    useEffect(() => {
        if (!dropdownOpen) return;

        const handleOutsideMouseDown = (event: MouseEvent) => {
            if (!dropdownRef.current || dropdownRef.current.contains(event.target as Node)) return;
            setDropdownOpen(false);
            if (selectedBroker) {
                setSearchQuery(getBrokerInputLabel(selectedBroker));
            }
        };

        document.addEventListener('mousedown', handleOutsideMouseDown);
        return () => document.removeEventListener('mousedown', handleOutsideMouseDown);
    }, [dropdownOpen, selectedBroker]);

    const configuration = getRuntimeBrokerConfiguration();

    // The chosen SSO broker belongs to the handoff. The password form keeps
    // its own broker selection, credential checks, and feedback timing.
    const runAuthentication = async (ssoBroker: BrokerServerItem | false = false) => {
        const isSsoSignIn = Boolean(ssoBroker);
        if (submittingRef.current) return;
        if (restoring && !isSsoSignIn) return;
        const ssoCapture = isSsoSignIn ? takePendingWebTerminalSso() : null;
        if (isSsoSignIn && !ssoCapture) return;
        const operation = captureCredentialGuard(!isSsoSignIn);
        submittingRef.current = true;
        beginLoginPerformanceMeasurement();
        setLoading(true);
        setError(null);
        const feedbackPaintPromise = isSsoSignIn ? Promise.resolve() : waitForLoginFeedbackPaint();
        let committed = false;

        try {
            const authBroker = ssoBroker || selectedBroker;
            if (!authBroker) {
                throw new Error('Please select a broker server.');
            }

            if (!isSsoSignIn && isDesktopBrokerSelection && (
                brokerListStatus !== 'ready'
                || (searchQuery !== authBroker.broker_name && searchQuery !== getBrokerInputLabel(authBroker))
                || !isDirectoryBrokerSelectable(authBroker)
                || !brokerList.some(broker => broker.broker_id === authBroker.broker_id && getDirectoryBrokerServerUrl(broker) === authBroker.server_url && isDirectoryBrokerSelectable(broker))
                || verifiedBrokerTargetRef.current !== `${authBroker.broker_id}|${authBroker.server_url}`
            )) {
                throw new Error('Select an available broker and wait for the server check before logging in.');
            }
            if (!isSsoSignIn && (!username.trim() || !password.trim())) {
                throw new Error('Login and password are required');
            }

            if (isDesktopBrokerSelection && desktopPipelineSuspended() && !await operation.retryDesktopRoute()) {
                if (operation.isFormCurrent()) setError('Could not connect to the selected broker.');
                return;
            }
            const submitBroker = normalizeBrokerInfoForTarget(authBroker) as BrokerServerItem;
            const webTcpSso = isSsoSignIn && isWebTcpTerminal();
            const brokerServerUrl = webTcpSso ? window.location.origin
                : isDesktopBrokerSelection ? authBroker.server_url! : resolveBrokerBackendUrl(submitBroker);
            const brokerExtApiUrl = isDesktopBrokerSelection ? brokerServerUrl : resolveBrokerExtApiUrl(submitBroker);
            const tcpAddr = (webTcpSso ? getDesktopTcpRoute().tcpAddr : '') || authBroker.tcp_addr || submitBroker.tcp_addr;
            assertWebTcpLoginRoute(submitBroker.broker_id);
            const passwordRoute = captureBrokerPasswordRoute(submitBroker.broker_id, brokerExtApiUrl, tcpAddr);
            const persistPassword = isSsoSignIn ? null : preparePasswordPersistence(passwordRoute.scope, username.trim());
            const {
                authV2Api,
                persistBrokerSessionDiscovery,
            } = await preloadLoginTransportRuntime();

            if (!operation.isCurrent()) return;
            const { validateSavedPassword } = operation;
            if (validateSavedPassword && !await validateSavedPassword(passwordRoute.scope, passwordRoute.isScopeCurrent)) return;
            markAuthenticationRequestStarted();
            const authenticationPromise = ssoCapture
                ? runWebTerminalSsoExchange(ssoCapture, (ssoToken) => authV2Api.exchangeWebTerminalSso(ssoToken, {
                    baseUrl: passwordRoute.baseUrl,
                    skipDynamicUrl: true,
                    signal: operation.signal,
                    persistSession: false,
                }, submitBroker.broker_id))
                : authV2Api.login({
                    username,
                    password,
                    broker_id: submitBroker.broker_id,
                }, {
                    baseUrl: passwordRoute.baseUrl,
                    skipDynamicUrl: true,
                    headers: isDesktopBrokerSelection ? desktopLoginRouteHeaders(tcpAddr, passwordRoute.loginEndpoint, submitBroker.broker_id) : undefined,
                    signal: operation.signal,
                    persistSession: false,
                    ...(validateSavedPassword && {
                        credentialRouteIsCurrent: () => operation.isCurrent() && passwordRoute.isScopeCurrent(),
                        validateCredentialRetry: () => validateSavedPassword(passwordRoute.scope, passwordRoute.isScopeCurrent),
                    }),
                });

            // Dispatch the small, critical authentication request before a
            // cold App/CSS preload can compete for bandwidth and main-thread
            // evaluation. The large terminal graph still loads concurrently
            // while the broker processes the login request.
            const terminalReadyPromise = feedbackPaintPromise
                .then(() => onPrepareTerminal?.());
            void terminalReadyPromise.catch(() => undefined);
            void onPreloadTerminalPresentation?.();

            const data = await authenticationPromise;
            if (!operation.isCurrent()) return;
            if ((data.broker_id && data.broker_id !== submitBroker.broker_id)
                || (!isSsoSignIn && /^\d+$/.test(username.trim()) && data.account_login != null && String(data.account_login) !== username.trim())) {
                throw new Error('The broker did not return the requested account.');
            }

            const accountId = data.account_login ?? (isSsoSignIn ? '' : username);
            if (isSsoSignIn && ((typeof accountId !== 'number' && typeof accountId !== 'string')
                || !/^\d+$/.test(String(accountId)) || !Number.isSafeInteger(Number(accountId)) || Number(accountId) <= 0)) {
                throw new Error('The broker did not return a valid account login.');
            }
            const token = data.access_token || data.token;
            if (!token) throw new Error('No authentication token received');
            if (isSsoSignIn && (typeof token !== 'string' || token.trim() !== token)) {
                throw new Error('No authentication token received');
            }
            markAuthenticationAccepted();

            // Start the authenticated store import as soon as the broker accepts
            // the login. Secure password storage and the pending-feedback paint
            // can finish concurrently instead of delaying that import.
            const loginStoreRuntimePromise = loadAuthenticatedLoginStoreRuntime();
            void loginStoreRuntimePromise.catch(() => undefined);
            const persistenceError = savePassword
                ? 'Unable to save the password. Turn off Save password to log in without saving it.'
                : 'Unable to remove the old saved password. Try again.';
            let retireLegacyPassword;
            let passwordSaveUnavailable = false;
            try {
                retireLegacyPassword = await persistPassword?.(password, String(data.account_login ?? username.trim()), operation.isCurrent);
            } catch (error) {
                if (!(error instanceof SavedLoginOpenError)) throw new Error(persistenceError, { cause: error });
                passwordSaveUnavailable = true;
            }
            const toastRuntimePromise = passwordSaveUnavailable || (savePassword && retireLegacyPassword)
                ? import('../store/useTerminalToastStore').catch(() => undefined)
                : undefined;
            const [{ useAppStore }] = await Promise.all([loginStoreRuntimePromise, terminalReadyPromise]);
            const toastRuntime = toastRuntimePromise && await toastRuntimePromise;
            if (!operation.isCurrent()) return;

            const displayServerLabel = formatBrokerDisplayServer(authBroker)
                || String(authBroker.display_server || submitBroker.display_server || submitBroker.broker_name || '').trim();

            const expiresInSec = Number(data.expires_in);
            const rawExpiresAt = data.expires_at
                ?? (Number.isFinite(expiresInSec) && expiresInSec > 0 ? Date.now() + expiresInSec * 1000 : undefined);
            const sessionHandoff = createAuthenticatedSessionHandoff({ accountId, token, expiresAt: rawExpiresAt });
            if (!sessionHandoff) throw new Error('Authentication session handoff is invalid');

            const prepareCommit = retireLegacyPassword && (async (isCurrent: () => boolean) => {
                try {
                    await retireLegacyPassword(isCurrent);
                    return isCurrent();
                } catch (error) {
                    if (error instanceof SavedLoginOpenError) {
                        passwordSaveUnavailable = true;
                        return isCurrent();
                    }
                    if (isCurrent()) setError(persistenceError);
                    return false;
                }
            });

            const selectedRoutingIds = [
                submitBroker.feed_broker_id, submitBroker.feedBrokerId, authBroker.lookup_alias,
            ];
            const captionRoutingIds = getBrokerCaptionRoutingIds(submitBroker.broker_id, selectedRoutingIds, configuration, brokerServerUrl);
            const ownerRoutingIds = getBrokerCaptionOwnerRoutingIds(submitBroker.broker_id, selectedRoutingIds, configuration, brokerServerUrl);
            const captionFeedBrokerId = submitBroker.feed_broker_id || submitBroker.feedBrokerId;
            const configuredCaption = submitBroker.broker_id === configuration.brokerId
                && authBroker.server_url === configuredRuntimeBroker?.server_url
                ? cleanVerifiedBrokerNameForEndpoint(configuration.explicitBrokerName, configuration.brokerId, authBroker.server_url, ...captionRoutingIds) : '';
            const publishedCaption = cleanVerifiedBrokerNameForEndpoint(data.broker_name, submitBroker.broker_id, brokerServerUrl, ...captionRoutingIds);
            const hydratedCaption = cleanVerifiedBrokerNameForEndpoint(authBroker.displayName, submitBroker.broker_id, authBroker.server_url, ...captionRoutingIds);

            const commit = () => {
                persistBrokerSessionDiscovery({
                    ...data,
                    access_token: token,
                    broker_id: submitBroker.broker_id,
                    broker_name: authBroker.broker_name || submitBroker.broker_name,
                    display_server: displayServerLabel || submitBroker.broker_name,
                    broker_server: displayServerLabel || submitBroker.broker_name,
                    ...(authBroker.tcp_addr || (webTcpSso && tcpAddr) ? { tcp_addr: tcpAddr } : {}),
                    backend_url: brokerServerUrl,
                    market_api_url: brokerExtApiUrl,
                    server_url: brokerServerUrl,
                    ws_url: data.ws_url || submitBroker.ws_url,
                    feed_url: data.feed_url || submitBroker.feed_url || submitBroker.feed_ws_url,
                    feed_ws_url: data.feed_ws_url || submitBroker.feed_ws_url,
                    feed_status_url: data.feed_status_url || submitBroker.feed_status_url,
                    logo_url: data.logo_url?.trim() || submitBroker.logo_url,
                    theme_color: submitBroker.theme_color,
                }, {
                    notifySessionChange: false,
                    notifyAuthTokenUpdate: false,
                    captionBrokerName: publishedCaption
                        || hydratedCaption
                        || configuredCaption
                        || cleanBrokerName(authBroker.broker_name || submitBroker.broker_name, ...captionRoutingIds),
                    ...(publishedCaption || hydratedCaption ? { publishedCaptionScope: {
                        brokerId: submitBroker.broker_id, serverUrl: publishedCaption ? brokerServerUrl : authBroker.server_url || '',
                    } } : {}),
                    ...(typeof captionFeedBrokerId === 'string' ? { captionFeedBrokerId } : {}),
                });
                sessionStorage.removeItem('auth_token');
                for (const [key, value] of [['refresh_token', data.refresh_token], ['token_expires_at', sessionHandoff.expiresAt]] as const) {
                    sessionStorage.removeItem(key);
                    if (value) localStorage.setItem(key, String(value));
                    else localStorage.removeItem(key);
                }
                if (displayServerLabel) {
                    localStorage.setItem('rtx_broker_server', displayServerLabel);
                }
                localStorage.setItem(
                    LAST_AUTHENTICATED_BROKER_ID_KEY,
                    String(data.broker_id || submitBroker.broker_id),
                );
                updateDynamicUrls();
                markPostAuthenticationPhase('auth-session-persist');

                markPostAuthenticationPhase('auth-store-runtime');
                const appStore = useAppStore.getState();
                const loginNum = parseInt(String(accountId), 10);
                const tradingAccountType = resolveTradingAccountType(data);
                appStore.setAuthenticated(
                    true,
                    String(accountId),
                    token,
                    data.refresh_token,
                    sessionHandoff.expiresAt ?? undefined,
                    !isNaN(loginNum) ? {
                        login: loginNum,
                        name: getAuthenticatedAccountName(data),
                        server: displayServerLabel || submitBroker.broker_name || '',
                        captionRoutingIds: ownerRoutingIds.filter((value): value is string =>
                            typeof value === 'string' && Boolean(value.trim())),
                        ...(tradingAccountType ? { accountType: tradingAccountType, isLive: tradingAccountType === 'real' } : {}),
                        lastUsed: Date.now(),
                    } : undefined,
                    ...(isSsoSignIn ? ['web-terminal-sso'] as const : [] as const),
                );
                const sessionGeneration = passwordSaveUnavailable ? toastRuntime?.getCommittedBrokerAccountSessionGeneration() : undefined;
                window.dispatchEvent(new Event('auth:token-updated'));
                markPostAuthenticationPhase('auth-store-commit');

                // The terminal module was prepared while the broker request was in
                // flight. Keep the real login UI mounted until both authentication
                // and preparation finish, then cross to a complete viewport.
                markPostAuthenticationPhase('auth-terminal-ready');
                committed = true;
                onLogin(String(accountId), sessionHandoff);
                if (sessionGeneration !== undefined) toastRuntime?.useTerminalToastStore.getState().enqueue({
                    severity: 'warning',
                    title: tr('Save password'),
                    message: tr('Your password was not saved.'),
                }, {
                    brokerId: submitBroker.broker_id.trim(),
                    accountId: String(accountId).trim(),
                    generation: sessionGeneration,
                });
                markPostAuthenticationPhase('auth-handoff');
                scheduleAuthenticatedShellPaintMeasurement();

                // These values are useful on the next visit but are not required
                // to render or connect the authenticated viewport. Keep their
                // synchronous storage writes out of the first terminal paint.
                schedulePostLoginBookkeeping(() => {
                    localStorage.setItem('rtx_last_login', String(accountId));
                    // An SSO link does not change the saved-username choice made on the form.
                    if (!isSsoSignIn) {
                        if (rememberMe || savePassword) {
                            localStorage.setItem('rtx_saved_username', String(accountId));
                        } else {
                            localStorage.removeItem('rtx_saved_username');
                        }
                    }
                    localStorage.removeItem('rtx_saved_password');
                });
            };
            if (isDesktopBrokerSelection && tcpAddr && !isWebTcpTerminal()) {
                const switched = await switchDesktopTcpBroker({
                    broker_id: submitBroker.broker_id,
                    broker_name: authBroker.broker_name || submitBroker.broker_name,
                    tcp_addr: tcpAddr,
                    lookup_alias: authBroker.lookup_alias,
                }, operation.isCurrent, commit, operation.isFormCurrent, prepareCommit, operation.commitSavedPassword);
                if (!switched && operation.isFormCurrent()) setError(current => current || 'Could not connect to the selected broker.');
            } else {
                if (prepareCommit && !await prepareCommit(operation.isCurrent)) return;
                if (operation.commitSavedPassword) {
                    await operation.commitSavedPassword(() => operation.isCurrent() && passwordRoute.isScopeCurrent(), commit);
                } else commit();
            }

        } catch (err: unknown) {
            if (!isSsoSignIn && operation.isCurrent()) {
                const selectedRoutingIds = selectedBroker
                    ? getBrokerCaptionOwnerRoutingIds(selectedBroker.broker_id, [
                        selectedBroker.feed_broker_id, selectedBroker.feedBrokerId, selectedBroker.lookup_alias,
                    ], configuration, selectedBroker.server_url)
                    : [];
                const selectedCaptionIds = selectedBroker
                    ? getBrokerCaptionRoutingIds(selectedBroker.broker_id, [
                        selectedBroker.feed_broker_id, selectedBroker.feedBrokerId, selectedBroker.lookup_alias,
                    ], configuration, selectedBroker.server_url)
                    : [];
                const selectedBrokerCaption = selectedBroker
                    ? cleanVerifiedBrokerNameForEndpoint(selectedBroker.displayName, selectedBroker.broker_id ?? '', selectedBroker.server_url, ...selectedCaptionIds)
                        || cleanBrokerName(selectedBroker.broker_name, ...selectedCaptionIds)
                        || (selectedBroker.broker_id === configuration.brokerId && selectedBroker.server_url === configuredRuntimeBroker?.server_url
                            ? cleanVerifiedBrokerNameForEndpoint(configuration.explicitBrokerName, configuration.brokerId, selectedBroker.server_url, ...selectedCaptionIds)
                            : '')
                        || BROKER_PLACEHOLDER_NAME
                    : BROKER_PLACEHOLDER_NAME;
                setError(getLoginFailureMessage(err, tr, {
                    routingHandles: selectedRoutingIds,
                    brokerName: selectedBrokerCaption,
                }));
            }
        } finally {
            operation.dispose();
            submittingRef.current = false;
            setLoading(false);
            if (isSsoSignIn && !committed) setSsoState('failed');
        }
    };

    // The SSO effect reads the latest runAuthentication through this ref, so the effect does not
    // depend on a function that changes on every render. This effect is declared before the SSO
    // effect, so the ref is current when the SSO effect runs.
    const runAuthenticationRef = useRef(runAuthentication);
    useEffect(() => { runAuthenticationRef.current = runAuthentication; });

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        await runAuthentication(false);
    };

    const directoryRoute = ssoState === 'pending' && !configuredRuntimeBroker && isWebTcpTerminal()
        ? getDesktopTcpRoute()
        : null;
    const directoryBroker = brokerListStatus === 'ready' && directoryRoute?.brokerId && directoryRoute.tcpAddr
        ? brokerList.find(broker => broker.broker_id === directoryRoute.brokerId && isDirectoryBrokerSelectable(broker))
        : null;
    const ssoBroker = configuredRuntimeBroker || directoryBroker;

    // The timeout covers broker discovery only. The exchange has its own request timeout.
    useEffect(() => {
        if (ssoState !== 'pending') return;
        const timeout = window.setTimeout(() => {
            if (takePendingWebTerminalSso()) setSsoState('failed');
        }, WEB_TERMINAL_SSO_BROKER_WAIT_MS);
        return () => window.clearTimeout(timeout);
    }, [ssoState]);

    useEffect(() => {
        if (ssoState !== 'pending' || !hasPendingWebTerminalSso()) return;
        const requireHealthCheck = !configuredRuntimeBroker && isDesktopBrokerSelection;
        const start = resolveWebTerminalSsoStart({
            hasBroker: Boolean(ssoBroker),
            brokerDirectorySettled: brokerListStatus !== 'loading',
            requireHealthCheck,
            healthStatus,
        });
        if (start === 'wait') return;
        // StrictMode replays mount effects before this microtask runs. Only the
        // surviving effect may start an exchange with the single-use ticket.
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled) return;
            if (ssoBroker && start === 'start') {
                void runAuthenticationRef.current(ssoBroker);
            } else if (takePendingWebTerminalSso()) {
                setSsoState('failed');
            }
        });
        return () => { cancelled = true; };
    }, [ssoState, ssoBroker, brokerListStatus, healthStatus, configuredRuntimeBroker, isDesktopBrokerSelection]);

    if (ssoState === 'pending') return <TerminalLoadFallback message={WEB_TERMINAL_SSO_PENDING_MESSAGE} showMessage />;
    if (ssoState === 'failed') {
        return (
            <TerminalLoadFallback message={WEB_TERMINAL_SSO_FAILURE_MESSAGES.expired} isError>
                <div className="rtx-terminal-loading__actions">
                    <button type="button" onClick={() => {
                        setError(null);
                        setSsoState('idle');
                    }}>{tr('Back to sign in')}</button>
                </div>
            </TerminalLoadFallback>
        );
    }

    const isConfiguredBroker = selectedBroker?.broker_id === configuration.brokerId
        && selectedBroker?.server_url === configuredRuntimeBroker?.server_url;
    // Older caches can contain raw lookup handles without the directory's routing metadata.
    const isCachedDesktopPreview = isDesktopBrokerSelection && selectedBroker === startupBroker
        && (startupBroker !== configuredRuntimeBroker || !(configuration.brokerName || configuration.defaultMt5Server));
    const captionRoutingIds = getBrokerCaptionRoutingIds(selectedBroker?.broker_id, [
        selectedBroker?.feed_broker_id, selectedBroker?.feedBrokerId, selectedBroker?.lookup_alias,
    ], configuration, selectedBroker?.server_url);
    const verifiedDisplayName = cleanVerifiedBrokerNameForEndpoint(selectedBroker?.displayName, selectedBroker?.broker_id ?? '', selectedBroker?.server_url, ...captionRoutingIds);
    const directoryDisplayName = isCachedDesktopPreview ? '' : cleanBrokerName(selectedBroker?.broker_name, ...captionRoutingIds);
    const configuredDisplayName = !isCachedDesktopPreview && isConfiguredBroker
        ? cleanVerifiedBrokerNameForEndpoint(configuration.explicitBrokerName, configuration.brokerId, selectedBroker?.server_url, ...captionRoutingIds) : '';
    const selectedBrokerName = selectedBroker
        ? verifiedDisplayName || (configuration.pinned ? configuredDisplayName : '') || directoryDisplayName
            || configuredDisplayName || BROKER_PLACEHOLDER_NAME
        : 'Select broker';
    const selectedBrokerDisplayServer = getBrokerVisibleServerLabel(selectedBrokerName, selectedBroker?.tcp_addr, captionRoutingIds);
    const loginHeading = formatScreenedLoginHeading(selectedBrokerName, Boolean(selectedBroker));
    const brokerInitial = formatScreenedLoginMark(selectedBrokerName, Boolean(selectedBroker));
    const selectedInputLabel = getBrokerInputLabel(selectedBroker);
    const isSelectedInputQuery = selectedBroker
        && (searchQuery === selectedInputLabel || searchQuery === selectedBroker.broker_name);
    const selectedInputDisplay = searchQuery === selectedBroker?.broker_name && directoryDisplayName
        ? selectedBrokerName : selectedBrokerDisplayServer;
    const selectedInputMask = isSelectedInputQuery && searchQuery && searchQuery !== selectedInputDisplay
        ? { displayPrefix: selectedInputDisplay, queryPrefix: searchQuery } : null;
    const activeInputMask = selectedInputMask
        || (!isSelectedInputQuery && maskedSearchEdit?.query === searchQuery ? maskedSearchEdit : null);
    const visibleSearchQuery = activeInputMask
        ? activeInputMask.displayPrefix + searchQuery.slice(activeInputMask.queryPrefix.length) : searchQuery;
    const desktopLoginReady = brokerListStatus === 'ready' && selectedBroker && healthStatus === 'online'
        && (searchQuery === selectedBroker.broker_name || searchQuery === getBrokerInputLabel(selectedBroker))
        // eslint-disable-next-line react-hooks/refs -- verifiedBrokerTargetRef updates alongside healthStatus transitions and is read synchronously by runAuthentication; keeping ref avoids extra render cycles
        && verifiedBrokerTargetRef.current === `${selectedBroker.broker_id}|${selectedBroker.server_url}`;
    const healthLabel =
        healthStatus === 'online' ? 'Online'
            : healthStatus === 'checking' ? 'Checking'
                : healthStatus === 'offline' ? 'Unavailable'
                    : brokerListStatus === 'loading' ? 'Loading'
                        : 'Select';

    const healthTone =
        healthStatus === 'online' ? RTX5_GREEN
            : healthStatus === 'checking' ? '#f59e0b'
                : healthStatus === 'offline' ? '#ef4444'
                    : '#71717a';
    const filteredBrokers = filterBrokerDirectory(brokerList, searchQuery, selectedBroker);
    const loginHeroAsset = resolveLoginHeroAsset(selectedBroker);
    const isAccentLoginTheme = loginHeroAsset.theme === 'accent';
    const selectedBrokerThemeColor = normalizeBrokerThemeColor(selectedBroker?.theme_color);
    const loginOverlayClassName = [
        'rtx-login-overlay',
        isAccentLoginTheme ? 'rtx-login-overlay--accent' : '',
        isDesktopBrokerSelection && selectedBroker ? 'rtx-login-overlay--broker-selected' : '',
    ].filter(Boolean).join(' ');
    const loginFieldBlurBorder = isAccentLoginTheme ? ACCENT_LOGIN_FIELD_BORDER : LOGIN_FIELD_BORDER;
    const loginFieldFocus = isAccentLoginTheme ? ACCENT_LOGIN_FIELD_FOCUS : LOGIN_FIELD_FOCUS;
    const loginFieldFocusShadow = isAccentLoginTheme
        ? ACCENT_LOGIN_FIELD_FOCUS_SHADOW
        : LOGIN_FIELD_FOCUS_SHADOW;
    const brokerStatusTone = isAccentLoginTheme && healthStatus === 'online'
        ? ACCENT_LOGIN_FIELD_FOCUS
        : healthTone;
    const activeLabelStyle = isAccentLoginTheme ? accentLabelStyle : labelStyle;
    const loginHeroVisualStyle: React.CSSProperties = {
        backgroundColor: '#020507',
    };
    const loginOverlayStyle: LoginOverlayStyle = {
        '--rtx-broker-accent': selectedBrokerThemeColor || (isAccentLoginTheme ? ACCENT_LOGIN_FIELD_FOCUS : LOGIN_FIELD_FOCUS),
    };
    const desktopHeroFit = loginHeroAsset.fit ?? 'cover';
    const desktopHeroPosition = loginHeroAsset.position ?? 'center center';
    const loginHeroImageStyle: LoginHeroImageStyle = {
        '--rtx-login-hero-fit': desktopHeroFit,
        '--rtx-login-hero-position': desktopHeroPosition,
        '--rtx-login-hero-mobile-fit': loginHeroAsset.mobileFit ?? desktopHeroFit,
        '--rtx-login-hero-mobile-position': loginHeroAsset.mobilePosition ?? desktopHeroPosition,
    };
    const hasElectronWindowControls = typeof window !== 'undefined' && Boolean(window.electron?.window);
    const handleWindowControl = (
        event: React.MouseEvent<HTMLButtonElement>,
        action: 'close' | 'minimize' | 'maximize',
    ) => {
        event.preventDefault();
        event.stopPropagation();
        window.electron?.window?.[action]?.();
    };
    const openTcpEndpointDialog = () => {
        (window as unknown as { rtx5OpenTcpEndpointDialog?: () => void }).rtx5OpenTcpEndpointDialog?.();
    };

    return (
        <div
            onContextMenu={e => {
                e.preventDefault();
                e.stopPropagation();
            }}
            onMouseDownCapture={e => {
                const target = e.target as HTMLElement;
                if (!target.closest('[data-welcome-card], [data-window-controls]')) {
                    e.stopPropagation();
                }
            }}
            className={loginOverlayClassName}
            style={loginOverlayStyle}
            data-broker-id={selectedBroker?.broker_id || undefined}
            data-broker-presentation={isDesktopBrokerSelection && selectedBroker ? 'selected' : 'default'}
        >
            {hasElectronWindowControls && (
                <div className="rtx-login-window-controls" data-window-controls role="toolbar" aria-label={tr("Window controls")}>
                    <button
                        type="button"
                        className="rtx-login-window-control is-close"
                        aria-label={tr("Close")}
                        title={tr("Close")}
                        onMouseDown={e => e.stopPropagation()}
                        onClick={e => handleWindowControl(e, 'close')}
                    >
                        <LoginIcon name="x" size={14} strokeWidth={2.2} />
                    </button>
                    <button
                        type="button"
                        className="rtx-login-window-control is-minimize"
                        aria-label={tr("Minimize")}
                        title={tr("Minimize")}
                        onMouseDown={e => e.stopPropagation()}
                        onClick={e => handleWindowControl(e, 'minimize')}
                    >
                        <LoginIcon name="minus" size={15} strokeWidth={2.3} />
                    </button>
                    <button
                        type="button"
                        className="rtx-login-window-control is-maximize"
                        aria-label={tr("Maximize")}
                        title={tr("Maximize")}
                        onMouseDown={e => e.stopPropagation()}
                        onClick={e => handleWindowControl(e, 'maximize')}
                    >
                        <LoginIcon name="maximize" size={13} strokeWidth={2.1} />
                    </button>
                </div>
            )}
            <div className="rtx-login-stage">
                <aside className="rtx-login-visual" aria-hidden="true" style={loginHeroVisualStyle} data-broker-id={selectedBroker?.broker_id || undefined}>
                    <picture>
                        <source media="(max-width: 760px)" srcSet={loginHeroAsset.mobileSrc ?? loginHeroAsset.src} />
                        <img
                            src={loginHeroAsset.src}
                            alt=""
                            width={loginHeroAsset.width}
                            height={loginHeroAsset.height}
                            style={loginHeroImageStyle}
                            loading="eager"
                            decoding="sync"
                            fetchPriority="high"
                        />
                    </picture>
                    <div className="rtx-login-visual-shade" />
                    {isDesktopBrokerSelection && selectedBroker && (
                        <div key={selectedBroker.broker_id} className="rtx-login-broker-identity">
                            <div className="rtx-login-broker-identity-logo">
                                <BrokerLogoImage
                                    broker={selectedBroker}
                                    fallback={<span>{brokerInitial}</span>}
                                />
                            </div>
                            <div className="rtx-login-broker-identity-copy">
                                <span>{PLATFORM_TITLE}</span>
                                <strong>{selectedBrokerDisplayServer}</strong>
                            </div>
                        </div>
                    )}
                </aside>

                <main className="rtx-login-panel-wrap">
                    <section data-welcome-card className="rtx-login-panel" aria-label={tr("Terminal login")}>
                        <div className="rtx-login-body">
                            <header className="rtx-form-header">
                                <h1 className="rtx-login-title">
                                    <span className="rtx-login-title-text">{loginHeading}</span>
                                    {selectedBroker && <span className="rtx-login-title-logo-reveal" data-rtx-login-title-brand aria-hidden="true">
                                        <BrokerLogoImage
                                            broker={selectedBroker}
                                            appFallbackUrl=""
                                            className="rtx-login-title-logo rtx-login-title-logo--broker"
                                            fallback={<span className="rtx-login-title-brand">{brokerInitial}</span>}
                                        />
                                    </span>}
                                </h1>
                            </header>

                            <div className="rtx-broker-strip" style={{ flexWrap: 'wrap', gap: 8 }}>
                                <div className="rtx-route-row" style={{ minWidth: 0, flex: '1 1 160px' }}>
                                    <div className="rtx-route-logo">
                                        <BrokerLogoImage
                                            broker={selectedBroker}
                                            appFallbackUrl=""
                                            fallback={selectedBroker && <span>{brokerInitial}</span>}
                                        />
                                    </div>
                                    <div className="rtx-route-copy" style={{ minWidth: 0, overflow: 'hidden' }}>
                                        <span className="rtx-summary-label">{tr("Broker Server")}</span>
                                        <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={selectedBrokerDisplayServer}>
                                            {selectedBrokerDisplayServer}
                                        </strong>
                                    </div>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, marginLeft: 'auto' }}>
                                    <span className="rtx-broker-state" style={{ color: brokerStatusTone }}>
                                        <span style={{ background: brokerStatusTone }} />
                                        {healthLabel}
                                    </span>
                                    {isDesktopBrokerSelection && (
                                        <button
                                            type="button"
                                            onClick={openTcpEndpointDialog}
                                            title="Configure Broker Access Server"
                                            style={{
                                                padding: '3px 8px',
                                                borderRadius: 5,
                                                border: '1px solid rgba(53,216,178,0.35)',
                                                background: 'rgba(13,25,36,0.75)',
                                                color: '#86efac',
                                                fontSize: 11,
                                                fontFamily: 'monospace',
                                                cursor: 'pointer',
                                                whiteSpace: 'nowrap',
                                            }}
                                        >
                                            Server
                                        </button>
                                    )}
                                </div>
                            </div>

                            {error && (
                                <div className="rtx-login-error" role="alert">
                                    {error}
                                </div>
                            )}

                            <form
                                onSubmit={handleSubmit}
                                onPointerEnter={warmLoginPath}
                                onPointerDownCapture={warmLoginPath}
                                onInputCapture={warmLoginPath}
                                onFocusCapture={warmLoginTransport}
                                className="rtx-login-form"
                                aria-busy={loading}
                                data-rtx-login-form
                                data-login-submit-pending={loading ? 'true' : 'false'}
                            >
                                <div>
                                    <label htmlFor="rtxAccountId" style={activeLabelStyle}>{tr("Account ID")}</label>
                                    <div className="rtx-input-shell">
                                        <LoginIcon name="user" />
                                        <input
                                            id="rtxAccountId"
                                            name="accountId"
                                            type="text"
                                            placeholder={tr("Enter Account ID")}
                                            required
                                            autoFocus
                                            autoComplete="username"
                                            enterKeyHint="next"
                                            value={username}
                                            disabled={loading || (isDesktopBrokerSelection && !desktopLoginReady)}
                                            onChange={e => setUsername(e.target.value)}
                                            onKeyDown={e => {
                                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                                    e.preventDefault();
                                                    passwordInputRef.current?.focus();
                                                }
                                            }}
                                            style={inputStyle}
                                            onFocus={e => {
                                                const shell = e.currentTarget.parentElement;
                                                if (!shell) return;
                                                shell.style.borderColor = loginFieldFocus;
                                                shell.style.boxShadow = loginFieldFocusShadow;
                                            }}
                                            onBlur={e => {
                                                const shell = e.currentTarget.parentElement;
                                                if (!shell) return;
                                                shell.style.borderColor = loginFieldBlurBorder;
                                                shell.style.boxShadow = 'none';
                                            }}
                                        />
                                    </div>
                                </div>

                                <div>
                                    <label htmlFor="rtxPassword" style={activeLabelStyle}>{tr("Password")}</label>
                                    <div className="rtx-input-shell">
                                        <LoginIcon name="lock" />
                                        <input
                                            ref={passwordInputRef}
                                            id="rtxPassword"
                                            name="account-key"
                                            type="text"
                                            className={showPassword ? undefined : 'rtx-secret-input'}
                                            placeholder={tr("Enter Password")}
                                            required
                                            autoComplete="off"
                                            spellCheck={false}
                                            autoCorrect="off"
                                            autoCapitalize="none"
                                            enterKeyHint="go"
                                            value={password}
                                            disabled={loading || (isDesktopBrokerSelection && !desktopLoginReady)}
                                            onChange={e => setPassword(e.target.value)}
                                            onKeyDown={e => {
                                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                                    e.preventDefault();
                                                    if (!username.trim() || !password.trim()) {
                                                        e.currentTarget.form?.reportValidity?.();
                                                        return;
                                                    }
                                                    void handleSubmit(e);
                                                }
                                            }}
                                            style={inputStyle}
                                            onFocus={e => {
                                                const shell = e.currentTarget.parentElement;
                                                if (!shell) return;
                                                shell.style.borderColor = loginFieldFocus;
                                                shell.style.boxShadow = loginFieldFocusShadow;
                                            }}
                                            onBlur={e => {
                                                const shell = e.currentTarget.parentElement;
                                                if (!shell) return;
                                                shell.style.borderColor = loginFieldBlurBorder;
                                                shell.style.boxShadow = 'none';
                                            }}
                                        />
                                        <div className="rtx-password-actions">
                                            <button
                                                type="button"
                                                className="rtx-password-toggle"
                                                aria-label={showPassword ? tr("Hide password") : tr("Show password")}
                                                aria-controls="rtxPassword"
                                                aria-pressed={showPassword}
                                                title={showPassword ? tr("Hide password") : tr("Show password")}
                                                onMouseDown={e => e.preventDefault()}
                                                onClick={() => setShowPassword(value => !value)}
                                            >
                                                {showPassword ? (
                                                    <LoginIcon name="eye-off" className="rtx-field-end-icon" />
                                                ) : (
                                                    <LoginIcon name="eye" className="rtx-field-end-icon" />
                                                )}
                                            </button>
                                            <button
                                                type="button"
                                                className={`rtx-password-toggle${passwordCopied ? ' is-copied' : ''}`}
                                                aria-label={passwordCopied ? tr("Copied") : `${tr("Copy")} ${tr("Password")}`}
                                                aria-controls="rtxPassword"
                                                title={passwordCopied ? tr("Copied") : tr("Copy")}
                                                disabled={loading || !password}
                                                onMouseDown={e => e.preventDefault()}
                                                onClick={() => { void copyPassword(password); }}
                                            >
                                                {passwordCopied ? (
                                                    <LoginIcon name="check" size={16} className="rtx-field-end-icon" />
                                                ) : (
                                                    <LoginIcon name="copy" size={16} className="rtx-field-end-icon" />
                                                )}
                                            </button>
                                        </div>
                                    </div>
                                </div>

                                <div className="rtx-broker-field">
                                    <label htmlFor="rtxBrokerServer" style={activeLabelStyle}>{tr("Broker Server")}</label>
                                    <div
                                        ref={isDesktopBrokerSelection ? dropdownRef : undefined}
                                        className={`rtx-broker-input-wrap ${isDesktopBrokerSelection ? 'is-selectable' : 'is-locked'}`}
                                    >
                                        {selectedBroker && (
                                            <BrokerLogoImage broker={selectedBroker} className="rtx-broker-logo" fallback={<span className="rtx-broker-logo" aria-hidden="true">{brokerInitial}</span>} />
                                        )}
                                        <input
                                            ref={trackBrokerInput}
                                            id="rtxBrokerServer"
                                            name="brokerServer"
                                            type="text"
                                            placeholder={
                                                brokerListStatus === 'loading' ? tr("Resolving broker...") : isDesktopBrokerSelection ? tr("Search broker...") : tr("Broker resolved from domain")
                                            }
                                            required
                                            autoComplete="organization"
                                            value={visibleSearchQuery}
                                            disabled={loading}
                                            readOnly={!isDesktopBrokerSelection}
                                            role={isDesktopBrokerSelection ? 'combobox' : undefined}
                                            aria-readonly={!isDesktopBrokerSelection}
                                            aria-haspopup={isDesktopBrokerSelection ? 'listbox' : undefined}
                                            aria-expanded={isDesktopBrokerSelection ? dropdownOpen : undefined}
                                            aria-controls={isDesktopBrokerSelection ? 'rtxBrokerServerMenu' : undefined}
                                            title={isDesktopBrokerSelection ? tr("Choose broker server") : tr("Broker server is resolved automatically from this domain")}
                                            onInput={e => {
                                                if (!isDesktopBrokerSelection) return;
                                                const value = e.currentTarget.value;
                                                const editStart = brokerInputEditStartRef.current;
                                                brokerInputEditStartRef.current = null;
                                                // An edit that retains the selected label should search with
                                                // that label's original prefix while keeping the mask visible.
                                                if (activeInputMask && editStart !== null && editStart >= activeInputMask.displayPrefix.length
                                                    && value.startsWith(activeInputMask.displayPrefix)) {
                                                    const query = activeInputMask.queryPrefix + value.slice(activeInputMask.displayPrefix.length);
                                                    setMaskedSearchEdit({ ...activeInputMask, query });
                                                    setSearchQuery(query);
                                                } else {
                                                    setMaskedSearchEdit(null);
                                                    setSearchQuery(value);
                                                }
                                                setDropdownOpen(true);
                                            }}
                                            onFocus={refreshDesktopBrokerDirectory}
                                            onClick={refreshDesktopBrokerDirectory}
                                            onKeyDown={e => {
                                                if (!isDesktopBrokerSelection) return;
                                                if (e.key === 'Escape') {
                                                    setDropdownOpen(false);
                                                    if (selectedBroker) {
                                                        setSearchQuery(getBrokerInputLabel(selectedBroker));
                                                    }
                                                    return;
                                                }
                                                if (e.key === 'Enter' && dropdownOpen) {
                                                    e.preventDefault();
                                                    const selectableBroker = filteredBrokers.find(isDirectoryBrokerSelectable);
                                                    if (!selectableBroker) return;
                                                    handleSelectBroker(selectableBroker);
                                                }
                                            }}
                                            style={{
                                                ...inputStyle,
                                                paddingLeft: selectedBroker ? 42 : 16,
                                                paddingRight: isDesktopBrokerSelection ? 54 : 32,
                                                color: '#ffffff',
                                            }}
                                        />
                                        <div className="rtx-broker-input-state" aria-hidden="true">
                                            <span style={{ background: brokerStatusTone }} />
                                            {isDesktopBrokerSelection && (
                                                <LoginIcon
                                                    name="chevron-down"
                                                    size={14}
                                                    strokeWidth={2.2}
                                                    className={dropdownOpen ? 'is-open' : undefined}
                                                />
                                            )}
                                        </div>
                                        {isDesktopBrokerSelection && dropdownOpen && (
                                            <div id="rtxBrokerServerMenu" className="rtx-broker-menu" role="listbox">
                                                {brokerListStatus !== 'ready' || filteredBrokers.length === 0 ? (
                                                    <div className="rtx-broker-empty">{tr(brokerListStatus === 'loading' ? 'Loading broker servers...' : brokerListStatus === 'error' ? 'Broker list unavailable' : 'No brokers found')}</div>
                                                ) : (
                                                    filteredBrokers.map(item => {
                                                        const suspended = isBrokerSuspended(item);
                                                        const unavailable = !isDirectoryBrokerSelectable(item);
                                                        const routingIds = getBrokerCaptionRoutingIds(item.broker_id, [
                                                            item.feed_broker_id, item.feedBrokerId, item.lookup_alias,
                                                        ], configuration);
                                                        const name = cleanBrokerName(item.broker_name, ...routingIds) || BROKER_PLACEHOLDER_NAME;
                                                        const label = getBrokerVisibleServerLabel(name, item.tcp_addr, routingIds);
                                                        return (
                                                            <button
                                                                key={item.broker_id}
                                                                type="button"
                                                                role="option"
                                                                aria-selected={selectedBroker?.broker_id === item.broker_id}
                                                                aria-disabled={unavailable || undefined}
                                                                disabled={unavailable || loading}
                                                                title={suspended ? tr("{{value0}} is suspended", { value0: name }) : undefined}
                                                                onMouseDown={event => event.preventDefault()}
                                                                onClick={() => handleSelectBroker(item)}
                                                                className={`rtx-broker-option ${selectedBroker?.broker_id === item.broker_id ? 'is-selected' : ''}`}
                                                            >
                                                                <span>
                                                                    <BrokerLogoImage
                                                                        broker={item}
                                                                        fallback={<i aria-hidden="true">{formatScreenedLoginMark(name, true)}</i>}
                                                                    />
                                                                    <strong>{label}</strong>
                                                                </span>
                                                                {suspended ? <em>{tr("Suspended")}</em> : unavailable ? <em>{tr("Unavailable")}</em> : item.tcp_addr ? <em>{item.tcp_addr}</em> : item.region ? <em>{item.region}</em> : null}
                                                            </button>
                                                        );
                                                    })
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {isDesktopBrokerSelection && (brokerListStatus !== 'ready' || !selectedBroker) ? (
                                    <div className="rtx-inline-status" role="status">
                                        {tr(brokerListStatus === 'loading' ? 'Loading broker servers...' : brokerListStatus === 'error' ? 'Broker list unavailable. Please try again.' : 'No available broker servers.')}
                                        {brokerListStatus !== 'loading' && (
                                            <button type="button" className="rtx-broker-retry" onClick={() => setDirectoryAttempt(attempt => attempt + 1)}>
                                                {tr("Retry")}
                                            </button>
                                        )}
                                    </div>
                                ) : healthStatus === 'offline' && (
                                    <div className="rtx-inline-status is-offline" role="status">
                                        {tr("Broker server unreachable")}
                                        {isDesktopBrokerSelection && selectedBroker && (
                                            <button type="button" className="rtx-broker-retry" disabled={loading} onClick={() => void runHealthCheck(selectedBroker.server_url!, selectedBroker)}>
                                                {tr("Retry")}
                                            </button>
                                        )}
                                    </div>
                                )}

                                <div className="rtx-remember-row">
                                    <input
                                        type="checkbox"
                                        id="wtRemember"
                                        name="rememberAccountId"
                                        checked={rememberMe}
                                        onChange={e => setRememberMe(e.target.checked)}
                                    />
                                    <label htmlFor="wtRemember">{tr("Remember account ID")}</label>
                                </div>

                                <div className="rtx-remember-row">
                                    <input
                                        type="checkbox"
                                        id="wtSavePassword"
                                        name="savePassword"
                                        checked={savePassword}
                                        onChange={event => setSavePassword(event.target.checked)}
                                        disabled={loading || restoring || !passwordSavingAvailable}
                                    />
                                    <label htmlFor="wtSavePassword">{tr("Save password")}</label>
                                </div>
                                {storageError && <div className="rtx-inline-status" role="status">{tr(storageError)}</div>}
                                {needsPasswordReentry && <div className="rtx-inline-status" role="status">{tr("Please re-enter your password once after this update.")}</div>}

                                <button
                                    type="submit"
                                    disabled={loading || restoring || (isDesktopBrokerSelection && !desktopLoginReady)}
                                    aria-busy={loading}
                                    className="rtx-login-button"
                                    data-rtx-login-submit
                                    data-rtx-login-feedback={loading ? 'true' : undefined}
                                >
                                    <>
                                        {tr("Login")}<LoginIcon name="arrow-right" strokeWidth={2.2} />
                                    </>
                                </button>
                            </form>
                            {isDesktopBrokerSelection && (
                                <button
                                    type="button"
                                    className="rtx-login-open-account"
                                    data-rtx-login-open-account
                                    disabled={loading}
                                    onClick={() => setOpenAccountOpen(true)}
                                    onPointerEnter={() => { void openAccountFeature.preload(); }}
                                >
                                    {tr("Open an Account")}
                                </button>
                            )}
                            {openAccountOpen && (
                                <React.Suspense fallback={null}>
                                    <OpenAccountDialog isOpen onClose={() => setOpenAccountOpen(false)} />
                                </React.Suspense>
                            )}

                        </div>
                    </section>
                </main>
            </div>
        </div>
    );
}

const labelStyle: React.CSSProperties = {
    display: 'block',
    color: '#a9c8c2',
    fontSize: 14,
    fontWeight: 'var(--rtx-font-weight-control, 400)',
    lineHeight: '20px',
    letterSpacing: 0,
    marginBottom: 10,
    fontFamily: 'var(--font-login-sans, var(--font-sans))',
};

const accentLabelStyle: React.CSSProperties = {
    ...labelStyle,
    color: '#b8cdf0',
};

const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    minHeight: 50,
    padding: '0 16px',
    borderRadius: 6,
    border: '0',
    background: 'transparent',
    color: '#f4f4f5',
    fontSize: 14,
    fontWeight: 'var(--rtx-font-weight-body, 400)',
    lineHeight: '20px',
    outline: 'none',
    transition: 'border-color 0.15s, box-shadow 0.15s',
    fontFamily: 'var(--font-login-sans, var(--font-sans))',
};
