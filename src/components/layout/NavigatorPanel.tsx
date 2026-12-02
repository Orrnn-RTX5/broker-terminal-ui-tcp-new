import { desktopLoginRouteHeaders, desktopPipelineSuspended, getDesktopTcpRoute } from '../../services/desktopBrokerRouting';
import { brokerDisplayName, isBrokerName } from '../../services/brokerDisplayName';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import { useBrokerAccountSessionScope } from '../../hooks/useBrokerAccountSessionScope';
import { Icon } from '../ui/Icon';
import React, { lazy, useState, useEffect, useCallback, useMemo, useRef, useId } from 'react';
import { useAppStore, type SavedAccount } from '../../store/useAppStore';
import { Activity, ArrowDownToLine, ArrowUpFromLine, Bot, Code2, Download, FileCode, FolderOpen, Play, SlidersHorizontal, Square, Trash2 } from 'lucide-react';
import { openBottomDockTab, type BottomDockNavigationTab } from '../../services/bottomDockNavigation';
import { commandBus } from '../../services/commandBus';
import { getActiveChartCommandTarget } from '../../services/chartCommandTarget';
import {
    getActiveChartIndicatorBridge,
    getChartIndicatorBridge,
    type ChartIndicatorBridge,
    type IndicatorManager,
} from '../../services/indicatorManager';
import { useIndicatorPropertiesEditor } from '../../hooks/useIndicatorPropertiesEditor';
import { IndicatorPropertiesModalHost } from '../IndicatorPropertiesModalHost';
import { useDockLayoutStore } from '../../store/useDockLayoutStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { onWorkspaceSyncEvent } from '../../services/binaryTcpMarketStream';
import { DEFAULT_ORRNN_TEMPLATES } from '../../features/orrnn-editor/OrrnnEditorPanel';
import {
    OrrnnWorkspaceSyncService,
    createScriptUuid,
    deriveIndicatorInstanceUuid,
    uint8ToBase64,
} from '../../features/orrnn-editor/orrnnCompilerService';
import {
    BUILTIN_CATALOG_CATEGORIES,
    BUILTIN_INDICATOR_CATALOG,
    getBuiltinScriptId,
    loadBuiltinIndicatorSource,
    loadBuiltinRx5Bytes,
    type BuiltinIndicatorCatalogEntry,
} from '../../features/orrnn-editor/orrnnBuiltinCatalog';
import {
    LOCAL_ORRNN_CHANGED_EVENT,
    decodeLocalRx5ManifestTitle,
    deleteLocalOrrnnScript,
    folderForScriptMode,
    listLocalOrrnnScripts,
    loadPersistedBotSettings,
    openLocalDataFolder,
    readLocalRx5Bytes,
    type LocalOrrnnScriptEntry,
} from '../../features/orrnn-editor/orrnnLocalStorage';
import { localAlgoRunner, type LocalAttachedBotState } from '../../features/orrnn-editor/localAlgoRunner';
import { decodeAndVerifyRx5Async } from '../../features/orrnn-editor/orrnnRx5Codec';
import { signRx5PackageBytes } from '../../features/orrnn-editor/orrnnRx5Sign';
import {
    StrategyPropertiesDialog,
    type StrategyManifestLike,
    type StrategyPropertiesResult,
} from '../../features/orrnn-editor/StrategyPropertiesDialog';
import type { BarInput, OrrnnScriptMode, Rx5Manifest, UserScriptRecord } from '../../features/orrnn-editor/orrnnTypes';
import { liveBotsService, parseWorkspaceSyncPayload, type AlgoBotInstance } from '../../features/live-bots/liveBotsService';
import { ContextMenu, type ContextMenuItemConfig } from '../ui/ContextMenu';
import { RetainedLazyFeature } from '../../startup/RetainedLazyFeature';
import { openAccountFeature } from '../../startup/terminalFeatures';
import { AccountDeleteConfirmPopover } from './AccountDeleteConfirmPopover';
import { ChangePasswordDialog } from '../ChangePasswordDialog';
import { api } from '../../services/api';
import { getStoredBrokerServer } from '../../services/brokerServers';
import { useSavedAccountServerMigration } from '../../services/savedAccountServerMigration';
import { useKnownBrokerServerName } from '../../services/brokerServerIdentity';
import * as tradeApiModule from '../../api/trade';
import { brokerV2Api } from '../../api/trade';
import { parseTokenExpiresAt } from '../../api/client';
import { toLocalDevProxyUrl } from '../../config/api';
import { getBackendTarget, getRuntimeConfiguredBrokerId, getRuntimeDiscoveryBaseUrl, isDesktopBackendTarget } from '../../config/backendTarget.js';
import { assertBrokerRequestAllowed } from '../../api/brokerRequestGuard';
import { captureBrokerPasswordRoute } from '../../services/brokerPasswordRoute';
import {
    appendBrokerLogoVersionParam,
    buildBrokerDirectoryLogoUrl,
    getConfiguredBrokerLogoUrl,
    hasBrokerLogoVersionQuery,
    isPlaceholderBrokerLogoUrl,
    normalizeSameOriginHttpsUrl,
    shouldPreferDynamicLogoOverConfigured,
} from '../BrokerLogoImage';
import { BROKER_CHROME_EVENT, getBrokerChrome, type BrokerChromeState } from '../../services/brokerPresentation';
import { getCachedBrokerDirectory, loadAppBrokerDirectory } from '../../services/brokerDirectory';
import { runAfterTerminalReady } from '../../startup/runAfterTerminalReady';
import { openWebTrader } from '../../services/webTrader';
import {
    readSessionJson,
    SESSION_VIEW_KEYS,
    subscribeWorkspaceViewReset,
    writeSessionJson,
} from '../../services/sessionViewState';
import type { Broker, BrokerServer } from '../../types/api';
import { getDirectoryBrokerServerUrl, isDirectoryBrokerSelectable } from '../../services/brokerDiscovery';
import type { BrokerDiscoveryItem } from '../../services/brokerDiscovery';
import { getSavedAccountServerIdentities, isSavedAccountInBrokerSession, normalizeSavedAccountServer } from '../../services/savedAccountScope';
import { hasPersistedSavedAccount } from '../../services/savedAccountBookmarks';
import { createCommittedBrokerAccountSessionScope, getCommittedBrokerAccountSessionScope, getCommittedPasswordServerUrl, onCommittedBrokerAccountSessionScopeChange } from '../../services/brokerSession';
import { migrateLegacyAccountSessionPasswords } from '../../services/accountSessionCache';
import { loadSavedLogin, readSavedLoginRevision, runAtSavedLoginRevision, subscribeToSavedLoginRevision, supportsSavedLogins } from '../../services/savedLogins';
import { getBrokerSavedAccountTypes, resolveDisplayAccountType, resolveTradingAccountType, type TradingAccountType } from '../../services/tradingAccountType';
import './NavigatorPanel.css';

const LoginDialog = lazy(() => import('../LoginDialog').then(module => ({ default: module.LoginDialog })));
const OpenAccountDialog = openAccountFeature.Component;

const openNavigatorBottomDockTab = (tab: 'Script Editor' | 'Live Bots'): void => {
    try {
        if (typeof useDockLayoutStore.getState().addPanel === 'function') {
            openBottomDockTab(tab as unknown as BottomDockNavigationTab);
            return;
        }
    } catch {
        // Fall back to direct event dispatch if dock store is stubbed.
    }
    window.dispatchEvent(new CustomEvent('rtx:open-bottom-dock-tab', { detail: { tab } }));
};

type BrokerLogoInfo = {
    candidates: string[];
    brokerName: string;
};

type BrokerLogoTarget = { serverName: string; brokerId: string; serverUrl: string };
type StoredBrokerLogo = BrokerLogoTarget & { logoUrl: string; brokerName: string };
type BrokerMenuTarget = BrokerLogoTarget & { displayLabel: string };
type BrokerActionMenuState = BrokerMenuTarget & { position: { x: number; y: number }; scopeKey: string };

const brokerLogoKey = (target: BrokerLogoTarget) => JSON.stringify(target);

const normalizeNavigatorText = (value: unknown): string => String(value || '').trim();

const resolveAccountSwitchExpiry = (expiresAt: unknown, expiresIn: unknown): number | undefined => {
    const expiresInSec = Number(expiresIn);
    return parseTokenExpiresAt(expiresAt) ?? (expiresInSec > 0 ? Date.now() + expiresInSec * 1000 : undefined);
};

const getStoredNavigatorValue = (key: string): string => {
    if (typeof window === 'undefined') return '';
    return normalizeNavigatorText(localStorage.getItem(key));
};

const resolveNavigatorLogoUrl = (url: string, baseCandidates: string[]): string => {
    const rawUrl = normalizeNavigatorText(url);
    if (!rawUrl || isPlaceholderBrokerLogoUrl(rawUrl)) return '';
    if (/^(?:https?:|data:|blob:)/i.test(rawUrl)) {
        return toLocalDevProxyUrl(normalizeSameOriginHttpsUrl(rawUrl));
    }

    if (rawUrl.startsWith('/api/v1/brokers/') || rawUrl.startsWith('/api/v2/brokers/')) {
        const discoveryBase = normalizeSavedAccountServer(getRuntimeDiscoveryBaseUrl());
        if (discoveryBase) return toLocalDevProxyUrl(normalizeSameOriginHttpsUrl(`${discoveryBase}${rawUrl}`));
        for (const base of [...baseCandidates, getBackendTarget()]) {
            if (!/^https?:\/\//i.test(base)) continue;
            try {
                return toLocalDevProxyUrl(normalizeSameOriginHttpsUrl(new URL(rawUrl, `${base.replace(/\/+$/, '')}/`).toString()));
            } catch { /* Try next base. */ }
        }
        return '';
    }

    for (const base of baseCandidates) {
        if (!/^https?:\/\//i.test(base)) continue;
        try {
            return toLocalDevProxyUrl(normalizeSameOriginHttpsUrl(new URL(rawUrl, `${base.replace(/\/+$/, '')}/`).toString()));
        } catch { /* Try the next owned endpoint. */ }
    }
    return '';
};

const matchesBrokerServer = (
    server: BrokerServer | BrokerDiscoveryItem,
    target: BrokerLogoTarget,
): boolean => {
    if (!server || typeof server !== 'object') return false;
    const brokerId = normalizeNavigatorText(server.broker_id);
    // Broker IDs are opaque; hostnames, shared labels, ports and paths do not
    // establish ownership. A known ID and endpoint must both be compatible.
    if (target.brokerId && brokerId !== target.brokerId) return false;
    const endpoints = [server.server_url, server.backend_url, server.server]
        .map(normalizeNavigatorText).filter(value => /^https?:\/\//i.test(value))
        .map(normalizeSavedAccountServer);
    if (target.serverUrl && endpoints.length > 0) {
        return endpoints.includes(normalizeSavedAccountServer(target.serverUrl));
    }
    if (target.brokerId) return true;
    const identity = normalizeSavedAccountServer(target.serverName);
    return Boolean(identity) && [server.server, server.server_url, server.backend_url,
        server.broker_id, server.broker_name, 'name' in server ? server.name : '']
        .map(value => normalizeSavedAccountServer(normalizeNavigatorText(value))).includes(identity);
};

const buildBrokerLogoInfo = (
    target: BrokerLogoTarget,
    directoryBrokers: BrokerDiscoveryItem[],
    servers: BrokerServer[],
    brokers: Broker[],
    stored?: StoredBrokerLogo,
): BrokerLogoInfo => {
    const matches = [...servers, ...directoryBrokers].filter(server => matchesBrokerServer(server, target));
    const matchedIds = new Set(matches.map(server => normalizeNavigatorText(server.broker_id)).filter(Boolean));
    // An unbound legacy label shared by multiple brokers is ambiguous.
    const owned = !target.brokerId && matchedIds.size > 1 ? [] : matches;
    const brokerId = target.brokerId || normalizeNavigatorText(owned[0]?.broker_id);
    const broker = brokerId ? brokers.find(item => item.broker_id === brokerId) : undefined;
    const storedMatches = Boolean(
        stored
        && brokerId
        && brokerId === stored.brokerId
        && (
            !target.serverUrl
            || !/^https?:\/\//i.test(target.serverUrl)
            || !stored.serverUrl
            || normalizeSavedAccountServer(target.serverUrl) === normalizeSavedAccountServer(stored.serverUrl)
        ),
    );
    const chrome = getBrokerChrome();
    const chromeMatches = Boolean(
        brokerId
        && chrome.brokerId
        && chrome.brokerId.trim().toLowerCase() === brokerId.toLowerCase(),
    );
    const bases = [target.serverUrl, ...owned.flatMap(source => [source.server_url || '', source.backend_url || '']), getBackendTarget()].filter(Boolean);
    const candidates: string[] = [];
    const add = (value: string, sourceBases = bases) => {
        const url = resolveNavigatorLogoUrl(value, sourceBases);
        if (url && !candidates.includes(url)) candidates.push(url);
    };
    const configuredLogoUrl = getConfiguredBrokerLogoUrl(brokerId);
    const dynamicServerLogos = owned.map(source => ({
        raw: appendBrokerLogoVersionParam(
            source.logo_url || '',
            (source as { logo_version?: string; logo_updated_at?: string }).logo_version
            || (source as { logo_updated_at?: string }).logo_updated_at,
        ),
        bases: [source.server_url || '', source.backend_url || '', ...bases],
    }));
    const brokerLogoRaw = appendBrokerLogoVersionParam(
        broker?.logo_url || '',
        (broker as { logo_version?: string; logo_updated_at?: string } | undefined)?.logo_version
        || (broker as { logo_updated_at?: string } | undefined)?.logo_updated_at,
    );
    const liveChromeLogo = chromeMatches ? chrome.logoUrl : '';
    const liveStoredLogo = storedMatches ? (stored?.logoUrl || '') : '';

    const resolvedDynamicLogos = [
        ...dynamicServerLogos.map(entry => resolveNavigatorLogoUrl(entry.raw, entry.bases)),
        resolveNavigatorLogoUrl(brokerLogoRaw, bases),
        resolveNavigatorLogoUrl(liveChromeLogo, bases),
        resolveNavigatorLogoUrl(liveStoredLogo, bases),
    ].filter(Boolean);
    const hasPreferredDynamicLogo = resolvedDynamicLogos.some(
        url => shouldPreferDynamicLogoOverConfigured(configuredLogoUrl, url),
    );

    if (!hasPreferredDynamicLogo) {
        add(configuredLogoUrl);
    }
    // Prefer versioned live URLs first so all views show the exact latest uploaded logo.
    resolvedDynamicLogos.filter(url => hasBrokerLogoVersionQuery(url)).forEach(url => {
        if (!candidates.includes(url)) candidates.push(url);
    });
    resolvedDynamicLogos.forEach(url => {
        if (!candidates.includes(url)) candidates.push(url);
    });
    if (hasPreferredDynamicLogo) {
        add(configuredLogoUrl);
    }
    const directoryFallback = buildBrokerDirectoryLogoUrl(brokerId);
    add(directoryFallback);
    if (!directoryFallback && brokerId) {
        for (const base of bases) {
            if (!/^https?:\/\//i.test(base)) continue;
            add(buildBrokerDirectoryLogoUrl(brokerId, base));
        }
    }
    const sessionBrokerId = getStoredNavigatorValue('broker_id') || getStoredNavigatorValue('rtx_broker_id');
    const sessionBrokerName = getStoredNavigatorValue('broker_name');
    const explicitBrokerNames: unknown[] = [
        ...owned.flatMap(source => [source.broker_name, 'name' in source ? source.name : '']),
        broker?.name,
        storedMatches ? stored?.brokerName : '',
        brokerId && sessionBrokerId && brokerId === sessionBrokerId ? sessionBrokerName : '',
    ];
    const resolvedBrokerName = explicitBrokerNames
        .map(value => String(value ?? '').trim())
        .find(isBrokerName);

    return {
        candidates,
        brokerName: resolvedBrokerName || brokerDisplayName(target.serverName, brokerId),
    };
};

type LocalFolderKind = ReturnType<typeof folderForScriptMode>;

interface WorkspaceScriptEntry {
    scriptId: string;
    name: string;
    mode: OrrnnScriptMode;
    source: string;
    rx5Sha256: string;
    version: number;
    synced: boolean;
    hasRx5: boolean;
    storageKind?: string;
    localFolder?: LocalFolderKind;
}

type WarmupBarLike = {
    time: unknown;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
    barIndex?: number;
    isBarClosed?: boolean;
};

const extractNavigatorWarmupBars = (bridge: ChartIndicatorBridge | null): BarInput[] | undefined => {
    if (!bridge) return undefined;
    const mgr = bridge.getIndicatorManager?.() as
        | (IndicatorManager & { getOHLCData?: () => readonly WarmupBarLike[] })
        | undefined;
    const host = bridge.getOrrnnHost?.() as { getBars?: () => readonly WarmupBarLike[] } | undefined;
    const raw = mgr?.getOHLCData?.() ?? host?.getBars?.();
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    const out: BarInput[] = [];
    for (let i = 0; i < raw.length; i++) {
        const b = raw[i];
        const timeSec = Number(b?.time);
        if (!Number.isFinite(timeSec)) continue;
        out.push({
            time: timeSec,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volume ?? 0,
            barIndex: typeof b.barIndex === 'number' ? b.barIndex : i,
            isBarClosed: b.isBarClosed ?? (i < raw.length - 1),
        });
    }
    return out.length > 0 ? out : undefined;
};

const inferScriptMode = (source: string, explicitMode?: string): OrrnnScriptMode => {
    const normalized = String(explicitMode || '').trim().toLowerCase();
    if (normalized === 'algo' || normalized === 'strategy' || normalized === 'indicator') {
        return normalized;
    }
    if (/^\s*algo\s*\(/m.test(source)) return 'algo';
    if (/^\s*strategy\s*\(/m.test(source)) return 'strategy';
    return 'indicator';
};

const deriveNavigatorBotMagicNumber = (scriptId: string, symbol: string): number => {
    const raw = `${scriptId}:${symbol.toUpperCase()}`;
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
        h = Math.imul(h ^ raw.charCodeAt(i), 16777619) >>> 0;
    }
    return 100000 + (h % 899999);
};

type Rx5IconRootProps = {
    kind: OrrnnScriptMode;
    variant: 'compiled' | 'source';
    children: React.ReactNode;
};

function Rx5IconRoot({ kind, variant, children }: Rx5IconRootProps) {
    return (
        <svg
            width={16}
            height={16}
            viewBox="0 0 32 32"
            fill="none"
            aria-hidden="true"
            focusable="false"
            data-rx5-icon={variant}
            data-rx5-kind={kind}
            className="inline-block flex-shrink-0"
            shapeRendering="geometricPrecision"
        >
            {children}
        </svg>
    );
}

/** Shared standalone heraldic shield geometry (mirrors src/assets/file-icons/*.svg and the Windows .ico generator). */
const RX5_SHIELD_OUTER_PATH =
    'M16 1.8C20.8 1.8 25.4 3.1 28 4.7c.8.5 1.2 1.2 1.2 2.1V15c0 7.6-6.2 12.5-12.4 15-.5.2-1.1.2-1.6 0C9 27.5 2.8 22.6 2.8 15V6.8c0-.9.4-1.6 1.2-2.1C6.6 3.1 11.2 1.8 16 1.8Z';
const RX5_SHIELD_INNER_PATH =
    'M16 3.3c4.2 0 8.4 1.1 10.8 2.6.6.3.9.9.9 1.5v7.5c0 6.7-5.5 11.1-11.2 13.5-.3.1-.7.1-1 0C9.8 26 4.3 21.6 4.3 14.9V7.4c0-.6.3-1.2.9-1.5C7.6 4.4 11.8 3.3 16 3.3Z';
const RX5_SHIELD_GLOSS_PATH =
    'M16 3.4c4 0 8 1.1 10.4 2.5.5.3.9.8 1 1.4v4.2c-4.8 2.3-14.4 3.7-22.8 2.7V7.3c.1-.6.5-1.1 1-1.4C8 4.5 12 3.4 16 3.4Z';
const RX5_GEAR_RING_PATH =
    'M22.02 14L24.01 14.3V16.7L22.02 17A6.2 6.2 0 0 1 20.31 19.96L21.04 21.84 18.97 23.04 17.71 21.46A6.2 6.2 0 0 1 14.29 21.46L13.03 23.04 10.96 21.84 11.69 19.96A6.2 6.2 0 0 1 9.98 17L7.99 16.7V14.3L9.98 14A6.2 6.2 0 0 1 11.69 11.04L10.96 9.16 13.03 7.96 14.29 9.54A6.2 6.2 0 0 1 17.71 9.54L18.97 7.96 21.04 9.16 20.31 11.04A6.2 6.2 0 0 1 22.02 14ZM20.3 15.5a4.3 4.3 0 1 0-8.6 0 4.3 4.3 0 1 0 8.6 0Z';
const RX5_LIGHTNING_PATH = 'M17.5 7.2 10.8 16.2h4.6L13.8 24l7.4-9.7h-4.7Z';

const RX5_SHIELD_PALETTE = {
    source: { top: '#fbbf24', mid: '#f59e0b', bottom: '#d97706', rim: '#fde68a', border: '#92400e', shadow: '#78350f' },
    expert: { top: '#22c55e', mid: '#16a34a', bottom: '#15803d', rim: '#4ade80', border: '#0f5132', shadow: '#052e16' },
    indicator: { top: '#2dd4bf', mid: '#14b8a6', bottom: '#0f766e', rim: '#99f6e4', border: '#115e59', shadow: '#0f4c45' },
    strategy: { top: '#a78bfa', mid: '#8b5cf6', bottom: '#6d28d9', rim: '#ddd6fe', border: '#4c1d95', shadow: '#3b0764' },
} as const;
type Rx5ShieldStyle = keyof typeof RX5_SHIELD_PALETTE;

function Rx5ShieldGlyph({ style }: { style: Rx5ShieldStyle }) {
    const palette = RX5_SHIELD_PALETTE[style];
    const stroke = { strokeWidth: 2.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
    if (style === 'source') {
        return (
            <>
                <path d="M11.6 11.9 7.8 15.9l3.8 4M20.4 11.9l3.8 4-3.8 4M17.5 10.7l-3 10.4" stroke={palette.shadow} strokeOpacity={0.37} {...stroke} />
                <path d="M11.6 11.2 7.8 15.2l3.8 4M20.4 11.2l3.8 4-3.8 4M17.5 10l-3 10.4" stroke="#ffffff" {...stroke} />
            </>
        );
    }
    if (style === 'indicator') {
        return (
            <>
                <path d="M7.8 16h16.4" fill="none" stroke="#ffffff" strokeOpacity={0.37} strokeWidth={1.2} strokeLinecap="round" />
                <path d="M7.8 18.8l3.9-6 3.6 7.3 4.4-8.9 4.5 4.5" stroke={palette.shadow} strokeOpacity={0.37} {...stroke} />
                <path d="M7.8 18.1l3.9-6 3.6 7.3 4.4-8.9 4.5 4.5" stroke="#ffffff" {...stroke} />
            </>
        );
    }
    if (style === 'strategy') {
        return (
            <>
                <path d="M8.2 21.1l5.2-5.4 3.2 3 6.4-7.2M18 11.1h5.4v5.4" stroke={palette.shadow} strokeOpacity={0.37} {...stroke} />
                <path d="M8.2 20.4l5.2-5.4 3.2 3 6.4-7.2M18 10.4h5.4v5.4" stroke="#ffffff" {...stroke} />
            </>
        );
    }
    return (
        <>
            <path d={RX5_GEAR_RING_PATH} transform="translate(0 0.7)" fill={palette.shadow} fillOpacity={0.37} fillRule="evenodd" />
            <path d={RX5_GEAR_RING_PATH} fill="#ffffff" fillOpacity={0.8} fillRule="evenodd" />
            <path d={RX5_LIGHTNING_PATH} transform="translate(0 0.7)" fill={palette.shadow} fillOpacity={0.37} />
            <path d={RX5_LIGHTNING_PATH} fill="#ffffff" stroke={palette.bottom} strokeWidth={1.4} strokeLinejoin="round" paintOrder="stroke fill" />
        </>
    );
}

/**
 * Standalone MT5-style metallic shield icons for .orrnn sources (amber </> shield) and compiled .rx5 binaries
 * (emerald lightning-gear = Expert, cyan-teal wave = Indicator, royal-violet trend arrow = Strategy). Glyphs only, no text.
 */
function Rx5FileIcon({ kind, compiled }: { kind: OrrnnScriptMode; compiled: boolean }) {
    const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const shieldId = `rx5-shield-${uid}`;
    const glossId = `rx5-gloss-${uid}`;
    const style: Rx5ShieldStyle = !compiled
        ? 'source'
        : kind === 'indicator'
            ? 'indicator'
            : kind === 'strategy'
                ? 'strategy'
                : 'expert';
    const palette = RX5_SHIELD_PALETTE[style];

    return (
        <Rx5IconRoot kind={kind} variant={compiled ? 'compiled' : 'source'}>
            <defs>
                <linearGradient id={shieldId} x1="0.12" y1="0.06" x2="0.88" y2="0.96">
                    <stop offset="0" stopColor={palette.top} />
                    <stop offset="0.52" stopColor={palette.mid} />
                    <stop offset="1" stopColor={palette.bottom} />
                </linearGradient>
                <linearGradient id={glossId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#ffffff" stopOpacity={0.29} />
                    <stop offset="1" stopColor="#ffffff" stopOpacity={0.02} />
                </linearGradient>
            </defs>
            <path d={RX5_SHIELD_OUTER_PATH} transform="translate(0 0.85)" fill="#000000" fillOpacity={0.24} />
            <path d={RX5_SHIELD_OUTER_PATH} fill={`url(#${shieldId})`} stroke={palette.border} strokeWidth={1.25} strokeLinejoin="round" />
            <path d={RX5_SHIELD_GLOSS_PATH} fill={`url(#${glossId})`} />
            <path d={RX5_SHIELD_INNER_PATH} fill="none" stroke={palette.rim} strokeOpacity={0.8} strokeWidth={0.95} strokeLinejoin="round" />
            <Rx5ShieldGlyph style={style} />
        </Rx5IconRoot>
    );
}

function Rx5ModeTag({ mode }: { mode: 'local' | 'server' }) {
    const color = mode === 'local' ? 'var(--color-profit)' : 'var(--color-info)';
    return (
        <span
            data-testid={`rx5-mode-tag-${mode}`}
            className="inline-flex items-center rounded-sm px-[3px] text-[9px] font-semibold leading-[12px] tracking-tight"
            style={{ color, border: `1px solid ${color}`, fontFamily: 'var(--font-mono, monospace)' }}
        >
            {mode === 'local' ? 'LOCAL' : '24/7'}
        </span>
    );
}

/** Multi-tab aware view of localAlgoRunner (contextId + symbol keyed bots). */
type MultiTabLocalRunner = {
    getAttachedBot?: (contextId: string, symbol?: string) => LocalAttachedBotState | null;
    detachBot: (contextIdOrKey: string, symbol?: string) => boolean;
};

const getLocalBotKey = (bot: LocalAttachedBotState): string => (
    (bot as LocalAttachedBotState & { botKey?: string }).botKey || bot.contextId
);

const formatScriptTreeLabel = (script: WorkspaceScriptEntry, manifestTitle?: string): string => {
    const isCompiled = Boolean(script.hasRx5 || (script.synced && script.rx5Sha256));
    const cleanTitle = (manifestTitle || '').trim().replace(/\.rx5$/i, '').trim();
    const baseName = isCompiled && cleanTitle ? cleanTitle : script.name;
    return isCompiled ? `${baseName}.rx5` : `${script.name}.orrnn`;
};

const buildFallbackRx5Manifest = (
    scriptId: string,
    title: string,
    mode: OrrnnScriptMode,
    version = '1.0.0',
): Rx5Manifest => ({
    id: scriptId,
    title: title || 'Strategy',
    version,
    author_id: 'local-trader',
    engine_kind: 'orrnn-vm-v1',
    mode,
    overlay: true,
    separate_pane: false,
    inputs: [],
    required_symbols: [],
    required_tfs: [],
    max_bars_back: 500,
    permissions: {
        place_orders: mode === 'algo',
        modify_orders: mode === 'algo',
        simulated_orders: mode === 'strategy' || mode === 'algo',
        read_account: mode === 'strategy' || mode === 'algo',
        request_history: false,
        emit_alerts: true,
        gpu_compute: false,
    },
    gas_limit_per_bar: 250_000,
    max_heap_bytes: 4 * 1024 * 1024,
});

const getNavigatorAvailableSymbols = (): string[] => {
    try {
        const storeState = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
        const maybeSymbols = (storeState as { symbols?: unknown } | null)?.symbols;
        const fromSymbols = Array.isArray(maybeSymbols)
            ? maybeSymbols
                .map((entry) => (typeof entry === 'string' ? entry : String((entry as { symbol?: string })?.symbol ?? '')))
                .filter(Boolean)
            : [];
        const fromTicks = storeState?.ticks && typeof storeState.ticks === 'object'
            ? Object.keys(storeState.ticks)
            : [];
        return Array.from(new Set([...fromSymbols, ...fromTicks].map((sym) => sym.trim()).filter(Boolean)));
    } catch {
        return [];
    }
};

const getNavigatorOpenPositionsCount = (symbol: string): number => {
    try {
        const target = symbol.trim().toUpperCase();
        if (!target) return 0;
        const storeState = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
        const positions = Array.isArray(storeState?.positions) ? storeState.positions : [];
        return positions.filter((pos) => String(pos?.symbol ?? '').trim().toUpperCase() === target).length;
    } catch {
        return 0;
    }
};

type StrategyPropsModalState =
    | {
        kind: 'attach-bot';
        script: WorkspaceScriptEntry;
        manifest: StrategyManifestLike;
        rx5Bytes: Uint8Array;
        rx5Sha256: string;
        contextId: string;
        symbol: string;
        timeframe: string;
        executionTarget: 'local' | 'server';
        initialValues?: Record<string, number | boolean | string>;
        initialAllowLiveTrading: boolean;
        initialVisible: boolean;
        initialAllowedTimeframes?: string[];
        openPositionsCount: number;
        availableSymbols: string[];
        warmupBars?: BarInput[];
    }
    | {
        kind: 'edit-local-bot';
        botKey: string;
        bot: LocalAttachedBotState;
        manifest: StrategyManifestLike;
        symbol: string;
        timeframe: string;
        initialValues: Record<string, number | boolean | string>;
        initialAllowLiveTrading: boolean;
        initialVisible: boolean;
        initialAllowedTimeframes?: string[];
        openPositionsCount: number;
        availableSymbols: string[];
    }
    | {
        kind: 'attach-indicator';
        script: WorkspaceScriptEntry;
        manifest: StrategyManifestLike;
        rx5Bytes: Uint8Array;
        symbol: string;
        timeframe: string;
        initialValues?: Record<string, number | boolean | string>;
        initialVisible: boolean;
        availableSymbols: string[];
    };

export const NavigatorPanel: React.FC = () => {
    const tr = useUiTranslation();
    const accountId = useAppStore(state => state.accountId);
    const savedAccounts = useAppStore(state => state.savedAccounts);
    const removeSavedAccount = useAppStore(state => state.removeSavedAccount);
    const addSavedAccount = useAppStore(state => state.addSavedAccount);
    const isAuthenticated = useAppStore(state => state.isAuthenticated);
    const sessionScope = useBrokerAccountSessionScope();
    // One group per broker: accounts saved under the build fallback server key
    // join the broker's real key once its config is available (re-renders the
    // group labels with the broker-published server name as well).
    useSavedAccountServerMigration();
    const knownBrokerServerName = useKnownBrokerServerName();
    // Capture aliases at committed login boundaries, not while another broker
    // is being selected. Same-login broker switches also change this scope.
    const { brokerScope, accountServerIdentities, storedBrokerLogo } = useMemo(() => {
        const scope = getCommittedBrokerAccountSessionScope();
        const stored: StoredBrokerLogo = {
            serverName: getStoredBrokerServer(),
            brokerId: getStoredNavigatorValue('broker_id') || getStoredNavigatorValue('rtx_broker_id'),
            serverUrl: getStoredNavigatorValue('server_url') || getStoredNavigatorValue('backend_url'),
            logoUrl: getStoredNavigatorValue('logo_url'),
            brokerName: getStoredNavigatorValue('broker_name'),
        };
        const storageMatches = !scope.authenticated || (stored.brokerId === scope.brokerId
            && normalizeSavedAccountServer(stored.serverUrl) === normalizeSavedAccountServer(scope.serverUrl));
        return {
            brokerScope: scope,
            accountServerIdentities: getSavedAccountServerIdentities(),
            storedBrokerLogo: storageMatches ? stored : undefined,
        };
    }, [sessionScope, knownBrokerServerName]);

    const desktopBackend = isDesktopBackendTarget();
    const [desktopRouteTick, setDesktopRouteTick] = useState(0);
    useEffect(() => {
        if (!desktopBackend || typeof window === 'undefined') return undefined;
        const syncRoute = () => setDesktopRouteTick((v) => v + 1);
        window.addEventListener('rtx5:broker-routing-changed', syncRoute);
        window.addEventListener('rtx5:native-route-acknowledged', syncRoute);
        return () => {
            window.removeEventListener('rtx5:broker-routing-changed', syncRoute);
            window.removeEventListener('rtx5:native-route-acknowledged', syncRoute);
        };
    }, [desktopBackend]);

    // Deployment the terminal currently points at. Logged out, prefer the active
    // desktop runtime broker configuration, falling back to storage routing keys.
    const currentDeployment = useMemo(() => {
        void desktopRouteTick;
        if (brokerScope.authenticated) {
            return { brokerId: brokerScope.brokerId, serverUrl: brokerScope.serverUrl };
        }
        const desktopBrokerId = desktopBackend
            ? (getDesktopTcpRoute().brokerId || getRuntimeConfiguredBrokerId() || '').trim()
            : '';
        return {
            brokerId: desktopBrokerId || getStoredNavigatorValue('broker_id') || getStoredNavigatorValue('rtx_broker_id'),
            serverUrl: getStoredNavigatorValue('server_url') || getStoredNavigatorValue('backend_url'),
        };
    }, [brokerScope, desktopBackend, desktopRouteTick]);

    const isOutsideCurrentDeployment = useCallback((account: SavedAccount): boolean => !isAuthenticated && Boolean(
        (account.brokerId && currentDeployment.brokerId
            && account.brokerId.trim().toLowerCase() !== currentDeployment.brokerId.trim().toLowerCase())
        || (account.serverUrl && currentDeployment.serverUrl
            && normalizeSavedAccountServer(account.serverUrl) !== normalizeSavedAccountServer(currentDeployment.serverUrl)),
    ), [currentDeployment.brokerId, currentDeployment.serverUrl, isAuthenticated]);

    // Keep every saved account for future login. While authenticated, scope the tree to
    // the session. On a broker-configured desktop client while logged out, scope to the
    // configured deployment so leftover test accounts from unrelated brokers never leak in;
    // unpinned generic deployments keep listing all saved logins marked "other server".
    const desktopBrokerScoped = desktopBackend && Boolean(
        getDesktopTcpRoute().brokerId || getRuntimeConfiguredBrokerId(),
    );
    const visibleSavedAccounts = useMemo(() => {
        if (isAuthenticated) {
            return savedAccounts.filter(account => isSavedAccountInBrokerSession(account, brokerScope, accountServerIdentities));
        }
        if (desktopBrokerScoped && currentDeployment.brokerId) {
            const targetId = currentDeployment.brokerId.trim().toLowerCase();
            return savedAccounts.filter((account) => {
                if (isOutsideCurrentDeployment(account)) return false;
                if (account.brokerId) {
                    return account.brokerId.trim().toLowerCase() === targetId;
                }
                if (account.serverUrl && currentDeployment.serverUrl) {
                    return normalizeSavedAccountServer(account.serverUrl) === normalizeSavedAccountServer(currentDeployment.serverUrl);
                }
                return false;
            });
        }
        return savedAccounts;
    }, [
        isAuthenticated,
        savedAccounts,
        brokerScope,
        accountServerIdentities,
        desktopBrokerScoped,
        currentDeployment.brokerId,
        currentDeployment.serverUrl,
        isOutsideCurrentDeployment,
    ]);
    // A validated session exists independently of its optional saved bookmark.
    // Restored/legacy accounts must not be presented as logged out. Never use
    // a same-login bookmark from an unproven broker to fill this row's name.
    const visibleAccounts = useMemo(() => {
        const activeLogin = Number(accountId);
        if (isAuthenticated && brokerScope.authenticated && brokerScope.accountId === accountId
            && Number.isSafeInteger(activeLogin) && activeLogin > 0
            && !visibleSavedAccounts.some(account => String(account.login) === accountId)) {
            return [
                ...visibleSavedAccounts,
                {
                    login: activeLogin,
                    name: '',
                    server: brokerScope.serverUrl || brokerScope.brokerId,
                    brokerId: brokerScope.brokerId,
                    serverUrl: brokerScope.serverUrl,
                },
            ];
        }
        return visibleSavedAccounts;
    }, [isAuthenticated, brokerScope, accountId, visibleSavedAccounts]);
    const favoriteAccounts = (isAuthenticated ? visibleSavedAccounts : savedAccounts).filter(account => account.isFavorite);
    const isAccountActive = useCallback((account: SavedAccount) => isAuthenticated
        && account.login.toString() === accountId
        && isSavedAccountInBrokerSession(account, brokerScope, accountServerIdentities),
    [isAuthenticated, accountId, brokerScope, accountServerIdentities]);
    const accountKey = (account: SavedAccount) => JSON.stringify([
        account.brokerId || '', account.serverUrl || '', account.server, account.login,
    ]);

    const [loginDialogOpen, setLoginDialogOpen] = useState(false);
    const [openAccountDialogOpen, setOpenAccountDialogOpen] = useState(false);
    const [selectedAccountForLogin, setSelectedAccountForLogin] = useState<SavedAccount | null>(null);
    const [addAccountTarget, setAddAccountTarget] = useState<BrokerMenuTarget | null>(null);
    const [brokerActionMenu, setBrokerActionMenu] = useState<BrokerActionMenuState | null>(null);
    const [changePasswordDialogOpen, setChangePasswordDialogOpen] = useState(false);
    const [selectedAccountForPassword, setSelectedAccountForPassword] = useState<SavedAccount | null>(null);
    const [accountPendingDelete, setAccountPendingDelete] = useState<{ account: SavedAccount; scopeKey: string } | null>(null);
    const [switchingLogin, setSwitchingLogin] = useState<number | null>(null);
    const switchRequest = useRef<{ controller: AbortController; accountKey: string } | null>(null);
    const [accountRemovalOutcome, setAccountRemovalOutcome] = useState<'error' | 'bookmark-only' | null>(null);
    useEffect(() => () => {
        switchRequest.current?.controller.abort();
        switchRequest.current = null;
    }, []);
    const [brokerLogoState, setBrokerLogoState] = useState<{ scope: string; logos: Record<string, BrokerLogoInfo> }>({ scope: '', logos: {} });
    const [remoteScripts, setRemoteScripts] = useState<UserScriptRecord[]>([]);
    const [localScripts, setLocalScripts] = useState<LocalOrrnnScriptEntry[]>([]);
    const [localAttachedBots, setLocalAttachedBots] = useState<LocalAttachedBotState[]>(() =>
        localAlgoRunner.listAttachedBots(),
    );
    const algoTradingEnabled = useSettingsStore(state => state.automation.enableStrategies);
    const [liveAlgoBots, setLiveAlgoBots] = useState<AlgoBotInstance[]>([]);
    const [scriptActionMenu, setScriptActionMenu] = useState<{
        position: { x: number; y: number };
        items: ContextMenuItemConfig[];
        scopeKey: string;
    } | null>(null);
    const [manifestTitlesByScriptId, setManifestTitlesByScriptId] = useState<Record<string, string>>({});
    const [strategyPropsModal, setStrategyPropsModal] = useState<StrategyPropsModalState | null>(null);
    const [strategyPropsWarning, setStrategyPropsWarning] = useState<string | null>(null);
    const [strategyPropsConfirmedSignature, setStrategyPropsConfirmedSignature] = useState<string | null>(null);
    const [strategyPropsSubmitting, setStrategyPropsSubmitting] = useState(false);
    const indicatorPropsEditor = useIndicatorPropertiesEditor();
    const decodedTitleCacheKeysRef = useRef<Map<string, string>>(new Map());
    const syncClientRef = useRef<OrrnnWorkspaceSyncService | null>(null);

    const workspaceScripts = useMemo<WorkspaceScriptEntry[]>(() => {
        const byId = new Map<string, WorkspaceScriptEntry>();
        for (const tpl of DEFAULT_ORRNN_TEMPLATES) {
            byId.set(tpl.id, {
                scriptId: tpl.id,
                name: tpl.name,
                mode: inferScriptMode(tpl.source),
                source: tpl.source,
                rx5Sha256: '',
                version: 1,
                synced: false,
                hasRx5: false,
            });
        }
        for (const rec of remoteScripts) {
            if (!rec.script_id || rec.deleted_at) continue;
            byId.set(rec.script_id, {
                scriptId: rec.script_id,
                name: rec.name,
                mode: inferScriptMode(rec.source_orrnn, rec.mode),
                source: rec.source_orrnn,
                rx5Sha256: rec.rx5_sha256 || '',
                version: rec.version || 1,
                synced: true,
                hasRx5: Boolean(rec.rx5_sha256),
            });
        }
        for (const local of localScripts) {
            const localMode = local.mode || inferScriptMode(local.sourceOrrnn ?? '');
            const localFolder = local.folder ?? folderForScriptMode(localMode);
            const matchKey = Array.from(byId.entries()).find(([, entry]) => (
                (local.scriptId && entry.scriptId === local.scriptId)
                || (entry.mode === localMode && entry.name.trim().toLowerCase() === local.name.trim().toLowerCase())
            ))?.[0];
            const existing = matchKey ? byId.get(matchKey) : undefined;
            const scriptId = local.scriptId || existing?.scriptId || deriveIndicatorInstanceUuid(localFolder, local.name);
            const mergedSource = local.sourceOrrnn || existing?.source || '';
            const mergedMode = local.mode || existing?.mode || inferScriptMode(mergedSource);
            const mergedSha = local.rx5Sha256 || existing?.rx5Sha256 || '';
            const mergedHasRx5 = Boolean(local.hasRx5 || local.rx5Sha256 || existing?.hasRx5);
            byId.set(matchKey ?? scriptId, {
                scriptId,
                name: local.name || existing?.name || 'Untitled',
                mode: mergedMode,
                source: mergedSource,
                rx5Sha256: mergedSha,
                version: existing?.version ?? 1,
                synced: existing?.synced ?? false,
                hasRx5: mergedHasRx5,
                storageKind: local.storageKind ?? existing?.storageKind,
                localFolder,
            });
        }
        return Array.from(byId.values());
    }, [localScripts, remoteScripts]);

    const menuScopeKey = `${sessionScope}:${isAuthenticated}:${accountId}`;
    const activeBrokerActionMenu = brokerActionMenu?.scopeKey === menuScopeKey ? brokerActionMenu : null;
    const activeScriptActionMenu = scriptActionMenu?.scopeKey === menuScopeKey ? scriptActionMenu : null;
    const activeAccountPendingDelete = accountPendingDelete?.scopeKey === menuScopeKey ? accountPendingDelete.account : null;

    useEffect(() => {
        localStorage.removeItem('rtx_saved_password');
        localStorage.removeItem('mt5_credentials');
        localStorage.removeItem('mt5_auto_login');
    }, []);

    useEffect(() => {
        let cancelled = false;
        const refreshLocalScripts = () => {
            void listLocalOrrnnScripts()
                .then((entries) => {
                    if (!cancelled) setLocalScripts(Array.isArray(entries) ? entries : []);
                })
                .catch(() => undefined);
        };
        refreshLocalScripts();
        window.addEventListener(LOCAL_ORRNN_CHANGED_EVENT, refreshLocalScripts);
        return () => {
            cancelled = true;
            window.removeEventListener(LOCAL_ORRNN_CHANGED_EVENT, refreshLocalScripts);
        };
    }, []);

    useEffect(() => {
        let cancelled = false;
        const candidates = workspaceScripts.filter((script) => script.hasRx5 && Boolean(script.localFolder));
        if (candidates.length === 0) return undefined;

        void Promise.all(
            candidates.map(async (script) => {
                const folder = script.localFolder ?? folderForScriptMode(script.mode);
                const sig = `${folder}:${script.name}:${script.rx5Sha256 || ''}`;
                if (decodedTitleCacheKeysRef.current.get(script.scriptId) === sig) {
                    return null;
                }
                const bytes = await readLocalRx5Bytes(folder, script.name).catch(() => null);
                if (!bytes || bytes.byteLength === 0) {
                    return null;
                }
                const decodedTitle = await decodeLocalRx5ManifestTitle(bytes).catch(() => null);
                decodedTitleCacheKeysRef.current.set(script.scriptId, sig);
                if (!decodedTitle) return null;
                return [script.scriptId, decodedTitle] as const;
            }),
        ).then((results) => {
            if (cancelled) return;
            const updates = results.filter((entry): entry is readonly [string, string] => Boolean(entry));
            if (updates.length === 0) return;
            setManifestTitlesByScriptId((prev) => {
                let changed = false;
                const next = { ...prev };
                for (const [id, title] of updates) {
                    if (next[id] !== title) {
                        next[id] = title;
                        changed = true;
                    }
                }
                return changed ? next : prev;
            });
        });

        return () => {
            cancelled = true;
        };
    }, [workspaceScripts]);

    useEffect(() => {
        setLocalAttachedBots(localAlgoRunner.listAttachedBots());
        return localAlgoRunner.subscribe(() => {
            setLocalAttachedBots(localAlgoRunner.listAttachedBots());
        });
    }, []);

    useEffect(() => {
        if (!isAuthenticated || !brokerScope.authenticated || !brokerScope.brokerId) {
            syncClientRef.current = null;
            setRemoteScripts([]);
            setLiveAlgoBots([]);
            return undefined;
        }

        let cancelled = false;
        const parsedLogin = Number(accountId || brokerScope.accountId || 0);
        const numericLogin = Number.isFinite(parsedLogin) ? parsedLogin : 0;
        const syncClient = new OrrnnWorkspaceSyncService({
            brokerId: brokerScope.brokerId,
            accountLogin: numericLogin,
        });
        syncClientRef.current = syncClient;

        void syncClient.getSnapshot().then((snap) => {
            if (!cancelled) {
                setRemoteScripts((snap.scripts ?? []).filter((rec) => !rec.deleted_at));
            }
        }).catch(() => undefined);

        const unsubScripts = syncClient.subscribe((delta) => {
            if (cancelled || delta.entity_type !== 'script') return;
            setRemoteScripts((prev) => {
                if (delta.op === 'delete') {
                    return prev.filter((item) => item.script_id !== delta.entity_id);
                }
                const payload = (delta.payload_json ?? delta.payload) as unknown as UserScriptRecord | undefined;
                if (!payload?.script_id) return prev;
                const next = prev.filter((item) => item.script_id !== payload.script_id);
                if (!payload.deleted_at) next.push(payload);
                return next;
            });
        });

        const refreshBots = () => {
            if (!brokerScope.brokerId || numericLogin <= 0) return;
            void liveBotsService.getSnapshot().then((res) => {
                // Killed server bots are dead history — hide them; stopped bots stay listed.
                if (!cancelled) setLiveAlgoBots((res.bots ?? []).filter((bot) => bot.status !== 'killed'));
            }).catch(() => undefined);
        };
        refreshBots();

        const handleLiveBotsRefresh = () => {
            refreshBots();
        };
        window.addEventListener('rtx:live-bots-refresh', handleLiveBotsRefresh);

        const unsubWireBots = onWorkspaceSyncEvent((event) => {
            if (cancelled) return;
            if (numericLogin > 0 && event.accountLogin !== numericLogin) return;
            const parsed = parseWorkspaceSyncPayload(event);
            if (parsed && (parsed.kind === 'workspace_invalidation' || parsed.entity_type === 'algo')) {
                refreshBots();
            }
        });

        return () => {
            cancelled = true;
            window.removeEventListener('rtx:live-bots-refresh', handleLiveBotsRefresh);
            unsubScripts();
            unsubWireBots();
            if (syncClientRef.current === syncClient) {
                syncClientRef.current = null;
            }
            syncClient.close();
        };
    }, [accountId, brokerScope.accountId, brokerScope.authenticated, brokerScope.brokerId, isAuthenticated]);

    // Group accounts by server
    const servers = Array.from(new Set(visibleAccounts.map(a => a.server)));
    const getLogoTarget = (serverName: string, account?: SavedAccount): BrokerLogoTarget => {
        if (isAuthenticated && brokerScope.authenticated) {
            return { serverName, brokerId: brokerScope.brokerId, serverUrl: brokerScope.serverUrl };
        }
        if (account?.brokerId || account?.serverUrl) {
            return { serverName, brokerId: account.brokerId || '', serverUrl: account.serverUrl || '' };
        }
        if (storedBrokerLogo && accountServerIdentities.has(normalizeSavedAccountServer(serverName))) {
            return { serverName, brokerId: storedBrokerLogo.brokerId, serverUrl: storedBrokerLogo.serverUrl };
        }
        return { serverName, brokerId: '', serverUrl: /^https?:\/\//i.test(serverName) ? serverName : '' };
    };
    const placeholderServer = getStoredBrokerServer();
    const logoTargets = [...visibleAccounts, ...favoriteAccounts].map(account => getLogoTarget(account.server, account));
    if (servers.length === 0) logoTargets.push(getLogoTarget(placeholderServer));
    const serverLogoKey = JSON.stringify([...new Map(logoTargets.map(target => [brokerLogoKey(target), target])).values()]);
    const brokerLogoScope = `${brokerScope.authenticated ? 'auth' : 'anon'}:${brokerScope.brokerId}:${brokerScope.serverUrl}`;
    const logoScopeKey = `${brokerLogoScope}:${serverLogoKey}`;
    // Clear old broker images during render, before effects or pending
    // discovery responses have a chance to run.
    const brokerLogos = brokerLogoState.scope === logoScopeKey ? brokerLogoState.logos : {};
    const logoFor = (serverName: string, account?: SavedAccount) => {
        const target = getLogoTarget(serverName, account);
        return brokerLogos[brokerLogoKey(target)] || buildBrokerLogoInfo(target, getCachedBrokerDirectory() || [], [], [], storedBrokerLogo);
    };
    const serverGroups = (() => {
        const groups = new Map<string, {
            serverName: string;
            displayLabel: string;
            brokerId: string;
            serverUrl: string;
            logoInfo: BrokerLogoInfo;
            accounts: SavedAccount[];
        }>();
        for (const acc of visibleAccounts) {
            const target = getLogoTarget(acc.server, acc);
            const info = logoFor(acc.server, acc);
            const displayLabel = info.brokerName || brokerDisplayName(acc.server, target.brokerId);
            const groupKey = target.brokerId
                ? `broker:${target.brokerId.toLowerCase()}|${normalizeSavedAccountServer(target.serverUrl).toLowerCase()}`
                : (displayLabel || acc.server).trim().toLowerCase();
            const existing = groups.get(groupKey);
            if (!existing) {
                groups.set(groupKey, {
                    serverName: acc.server,
                    displayLabel,
                    brokerId: target.brokerId,
                    serverUrl: target.serverUrl,
                    logoInfo: info,
                    accounts: [acc],
                });
            } else {
                const existingLoginIdx = existing.accounts.findIndex(item => item.login === acc.login);
                if (existingLoginIdx === -1) {
                    existing.accounts.push(acc);
                } else if (isAccountActive(acc) || (!existing.accounts[existingLoginIdx].name && acc.name)) {
                    existing.accounts[existingLoginIdx] = {
                        ...existing.accounts[existingLoginIdx],
                        ...acc,
                        name: acc.name || existing.accounts[existingLoginIdx].name,
                    };
                }
                if (isAccountActive(acc) || (existing.displayLabel === 'Broker' && displayLabel !== 'Broker')) {
                    existing.serverName = acc.server;
                    existing.displayLabel = displayLabel;
                    existing.brokerId = target.brokerId || existing.brokerId;
                    existing.serverUrl = target.serverUrl || existing.serverUrl;
                    existing.logoInfo = info;
                }
            }
        }
        return Array.from(groups.values());
    })();

    const storedBrokerLogoKey = storedBrokerLogo
        ? `${storedBrokerLogo.brokerId}|${storedBrokerLogo.serverUrl}|${storedBrokerLogo.logoUrl}`
        : '';

    const lastChromeLogoRef = useRef<string>(getBrokerChrome().logoUrl || '');
    const [chromeLogoRefreshTick, setChromeLogoRefreshTick] = useState(0);

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onBrokerChrome = (event: Event) => {
            const detail = (event as CustomEvent<BrokerChromeState>).detail;
            const nextLogo = normalizeNavigatorText(detail?.logoUrl);
            if (nextLogo && nextLogo !== lastChromeLogoRef.current) {
                lastChromeLogoRef.current = nextLogo;
                setChromeLogoRefreshTick(n => n + 1);
            }
        };
        window.addEventListener(BROKER_CHROME_EVENT, onBrokerChrome);
        return () => window.removeEventListener(BROKER_CHROME_EVENT, onBrokerChrome);
    }, []);

    useEffect(() => {
        let active = true;
        const targets = JSON.parse(serverLogoKey) as BrokerLogoTarget[];
        const update = (directory: BrokerDiscoveryItem[], brokerServers: BrokerServer[], brokers: Broker[]) => {
            if (!active) return;
            const logos = Object.fromEntries(targets.map(target => [brokerLogoKey(target),
                buildBrokerLogoInfo(target, directory, brokerServers, brokers, storedBrokerLogo)]));
            setBrokerLogoState({ scope: logoScopeKey, logos });
        };
        if (chromeLogoRefreshTick === 0) {
            update(getCachedBrokerDirectory() || [], [], []);
        }

        const loadBrokerLogos = async () => {
            try {
                const cachedDirectory = getCachedBrokerDirectory() || [];
                const [brokerServers, brokersData] = await Promise.all([
                    brokerV2Api.getServers().catch(() => [] as BrokerServer[]),
                    brokerV2Api.getBrokers().catch(() => ({ brokers: [] as Broker[], count: 0 })),
                ]);
                if (!active) return;

                const brokers = Array.isArray(brokersData?.brokers) ? brokersData.brokers : [];
                const safeBrokerServers = Array.isArray(brokerServers) ? brokerServers : [];
                update(cachedDirectory, safeBrokerServers, brokers);

                if (cachedDirectory.length === 0 || chromeLogoRefreshTick > 0) {
                    loadAppBrokerDirectory({ forceRefresh: chromeLogoRefreshTick > 0, desktop: isDesktopBackendTarget() })
                        .then((directoryBrokers) => {
                            if (!active || !directoryBrokers?.length) return;
                            update(directoryBrokers, safeBrokerServers, brokers);
                        })
                        .catch(() => undefined);
                }
            } catch (error) {
                console.error('[NavigatorPanel] Failed to load broker logos:', error);
            }
        };

        const cancelScheduledLogos = runAfterTerminalReady(() => { void loadBrokerLogos(); });

        return () => {
            active = false;
            cancelScheduledLogos();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serverLogoKey, logoScopeKey, storedBrokerLogoKey, chromeLogoRefreshTick]);

    const { hasDemoAndRealAccounts } = useMemo(
        () => getBrokerSavedAccountTypes(visibleAccounts),
        [visibleAccounts],
    );
    const hideAccountCreationScreens = Boolean(isAuthenticated && hasDemoAndRealAccounts);

    const handleLoginToAccount = (acc?: SavedAccount) => {
        setBrokerActionMenu(null);
        setAddAccountTarget(null);
        if (acc) {
            setSelectedAccountForLogin(acc);
            setLoginDialogOpen(true);
        } else if (!hideAccountCreationScreens && typeof window !== 'undefined' && (window as Window & { __RTX_APP_ACTIVE__?: boolean }).__RTX_APP_ACTIVE__) {
            window.dispatchEvent(new CustomEvent('rtx:openTradeAuth'));
        } else {
            setSelectedAccountForLogin(null);
            setLoginDialogOpen(true);
        }
    };

    // Logged out: a click opens the login prefilled with this account and remembers it. It never logs in silently.
    const openLoginForSavedAccount = (acc: SavedAccount) => {
        localStorage.setItem('rtx_saved_username', String(acc.login));
        localStorage.setItem('rtx_last_login', String(acc.login));
        handleLoginToAccount(acc);
    };

    const openBrokerActionMenu = (
        event: React.MouseEvent<HTMLDivElement>,
        target: BrokerMenuTarget,
    ) => {
        event.preventDefault();
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        const hasPointerCoords = event.clientX > 0 || event.clientY > 0;
        setBrokerActionMenu({
            ...target,
            scopeKey: menuScopeKey,
            position: {
                x: hasPointerCoords ? event.clientX : Math.round(rect.left + 16),
                y: hasPointerCoords ? event.clientY : Math.round(rect.bottom + 2),
            },
        });
    };

    const handleAddAnotherAccount = (target: BrokerMenuTarget) => {
        setBrokerActionMenu(null);
        setSelectedAccountForLogin(null);
        setAddAccountTarget(target);
        setLoginDialogOpen(true);
    };

    const handleSwitchAccount = async (acc: SavedAccount) => {
        switchRequest.current?.controller.abort();
        if (isAccountActive(acc)) {
            setSwitchingLogin(null);
            return;
        }

        localStorage.setItem('rtx_saved_username', String(acc.login));
        localStorage.setItem('rtx_last_login', String(acc.login));
        localStorage.removeItem('rtx_saved_password');

        const store = useAppStore.getState?.();
        const scope = getCommittedBrokerAccountSessionScope();
        const brokerId = acc.brokerId;
        const serverUrl = acc.serverUrl;
        const login = String(acc.login);
        // Silent switching is confined to bookmarks with the exact committed
        // deployment. A different deployment requires broker selection in Login.
        if (!store?.isAuthenticated || !scope.authenticated || !brokerId || !serverUrl
            || brokerId !== scope.brokerId || normalizeSavedAccountServer(serverUrl) !== scope.serverUrl) {
            setSwitchingLogin(null);
            handleLoginToAccount(acc);
            return;
        }

        const desktop = isDesktopBackendTarget();
        const nativeRoute = desktop ? getDesktopTcpRoute() : null;
        const request = new AbortController();
        switchRequest.current = { controller: request, accountKey: accountKey(acc) };
        const unsubscribe = onCommittedBrokerAccountSessionScopeChange(() => request.abort());
        let unsubscribeVault: (() => void) | undefined;
        const findBookmark = () => useAppStore.getState().savedAccounts.find(account => account.login === acc.login
            && account.brokerId === brokerId && normalizeSavedAccountServer(account.serverUrl || '') === scope.serverUrl);
        const isCurrent = () => {
            const current = useAppStore.getState();
            const routing = createCommittedBrokerAccountSessionScope({ authenticated: true, accountId: current.accountId });
            const native = desktop ? getDesktopTcpRoute() : null;
            return !request.signal.aborted && switchRequest.current?.controller === request
                && getCommittedBrokerAccountSessionScope() === scope
                && current.isAuthenticated && current.accountId === store.accountId && current.authToken === store.authToken
                && Boolean(findBookmark()) && hasPersistedSavedAccount(brokerId, scope.serverUrl, login)
                && routing.brokerId === brokerId && routing.serverUrl === scope.serverUrl
                && native === nativeRoute && !desktopPipelineSuspended()
                && (!native?.tcpAddr || native.brokerId === brokerId);
        };
        const applySession = (token: string, account: SavedAccount, refreshToken?: string, expiresAt?: number) => {
            for (const [key, value] of [['auth_token', token], ['refresh_token', refreshToken], ['token_expires_at', expiresAt], ['account_login', login]] as const) {
                sessionStorage.removeItem(key);
                if (value) localStorage.setItem(key, String(value));
                else localStorage.removeItem(key);
            }
            store.setAuthenticated(true, login, token, refreshToken, expiresAt, { ...account, lastUsed: Date.now() });
            window.dispatchEvent(new Event('auth:token-updated'));
        };

        try {
            if (!isCurrent()) return;
            const passwordServer = getCommittedPasswordServerUrl(scope);
            const directory = desktop ? (getCachedBrokerDirectory() ?? await loadAppBrokerDirectory({ desktop: true })) : [];
            if (!isCurrent()) return;
            const directoryBroker = directory?.find(broker =>
                broker.broker_id === brokerId && isDirectoryBrokerSelectable(broker)
                && normalizeSavedAccountServer(getDirectoryBrokerServerUrl(broker)) === scope.serverUrl
                && (!nativeRoute?.tcpAddr || broker.tcp_addr === nativeRoute.tcpAddr));
            const loginFn = 'authV2Api' in tradeApiModule ? tradeApiModule.authV2Api?.login : undefined;
            const passwordRoute = passwordServer && (!desktop || directoryBroker) && supportsSavedLogins() && loginFn
                ? captureBrokerPasswordRoute(brokerId, passwordServer, directoryBroker?.tcp_addr)
                : null;
            if (passwordRoute?.scope.serverUrl && loginFn) {
                const ownsPasswordRoute = () => isCurrent() && getCommittedPasswordServerUrl(scope) === passwordServer && passwordRoute.isScopeCurrent();
                assertBrokerRequestAllowed(passwordRoute.loginEndpoint, true);
                setSwitchingLogin(acc.login);
                unsubscribeVault = subscribeToSavedLoginRevision(() => request.abort());
                const revision = await readSavedLoginRevision();
                const ownsSavedPassword = async () => {
                    if (!ownsPasswordRoute() || await readSavedLoginRevision() !== revision) request.abort();
                    return ownsPasswordRoute();
                };
                await migrateLegacyAccountSessionPasswords();
                if (!ownsPasswordRoute()) return;
                const saved = await loadSavedLogin(passwordRoute.scope, login, ownsPasswordRoute);
                if (!await ownsSavedPassword() || !ownsPasswordRoute()) return;
                if (saved?.password && saved.login === login) {
                    const data = await loginFn({ username: login, password: saved.password, broker_id: brokerId }, {
                        baseUrl: passwordRoute.baseUrl,
                        skipDynamicUrl: true,
                        persistSession: false,
                        signal: request.signal,
                        headers: desktopLoginRouteHeaders(directoryBroker?.tcp_addr, passwordRoute.loginEndpoint),
                        credentialRouteIsCurrent: ownsPasswordRoute,
                        validateCredentialRetry: ownsSavedPassword,
                    });
                    const token = data.access_token || data.token;
                    if (token && (!data.broker_id || data.broker_id === brokerId)
                        && (data.account_login == null || String(data.account_login) === login)) {
                        const applied = await runAtSavedLoginRevision(revision, () => {
                            const bookmark = findBookmark();
                            // Another tab can clear the canonical session before its storage event arrives.
                            if (!bookmark || !ownsPasswordRoute() || !store.authToken || !store.accountId
                                || localStorage.getItem('auth_token') !== store.authToken
                                || localStorage.getItem('account_login') !== store.accountId) return false;
                            const expiresAt = resolveAccountSwitchExpiry(data.expires_at, data.expires_in);
                            const accountType = resolveTradingAccountType(data) ?? bookmark.accountType;
                            applySession(token, accountType ? { ...bookmark, accountType, isLive: accountType === 'real' } : bookmark,
                                data.refresh_token, expiresAt);
                            return true;
                        });
                        if (!applied) request.abort();
                        return;
                    }
                    if (!await ownsSavedPassword() || !ownsPasswordRoute()) return;
                }
            }
            if (isCurrent()) handleLoginToAccount(acc);
        } catch {
            if (isCurrent()) handleLoginToAccount(acc);
        } finally {
            unsubscribe();
            unsubscribeVault?.();
            if (switchRequest.current?.controller === request) {
                switchRequest.current = null;
                setSwitchingLogin(null);
            }
        }
    };

    const openAccountMenuItem: ContextMenuItemConfig = {
        label: 'Open an Account',
        icon: <Icon name="plus" size="xs" />,
        shortcut: 'Insert',
        action: () => setOpenAccountDialogOpen(true),
    };

    const getAccountContextMenuItems = (acc: SavedAccount): ContextMenuItemConfig[] => [
        ...(!hideAccountCreationScreens ? [openAccountMenuItem, { divider: true } as ContextMenuItemConfig] : []),
        {
            label: 'Login to Trade Account',
            icon: <Icon name="user" size="xs" />,
            shortcut: 'Enter',
            action: () => handleLoginToAccount(acc)
        },
        {
            label: 'Login to Web Trader',
            icon: <Icon name="globe" size="xs" />,
            disabled: !isAccountActive(acc),
            action: async () => {
                const result = await openWebTrader();
                window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                    detail: result.status === 'opened'
                        ? { message: `Opened ${result.brokerName} Web Trader.`, type: 'success' }
                        : { message: result.message, type: 'error' },
                }));
            },
        },
        { label: 'Login to RTX5.community', icon: <Icon name="zap" size="xs" />, disabled: true },
        { divider: true },
        {
            label: 'Change Password',
            icon: <Icon name="lock" size="xs" />,
            disabled: !isAccountActive(acc),
            action: () => {
                setSelectedAccountForPassword(acc);
                setChangePasswordDialogOpen(true);
            }
        },
        {
            label: 'Delete',
            icon: <Icon name="trash" size="xs" className="text-red-400" />,
            shortcut: 'Delete',
            action: () => {
                setAccountPendingDelete({ account: acc, scopeKey: menuScopeKey });
            }
        },
        { divider: true },
        { label: 'Deposit', icon: <ArrowDownToLine size={12} />, disabled: true },
        { label: 'Withdrawal', icon: <ArrowUpFromLine size={12} />, disabled: true },
        { divider: true },
        {
            label: acc.isFavorite ? 'Remove from Favorites' : 'Add to Favorites',
            icon: <Icon name="star" size="xs" />,
            action: () => addSavedAccount({ ...acc, isFavorite: !acc.isFavorite }),
        },
    ];

    const getGeneralAccountContextMenuItems = () => [
        ...(!hideAccountCreationScreens ? [openAccountMenuItem] : []),
        {
            label: 'Login to Trade Account',
            icon: <Icon name="user" size="xs" />,
            shortcut: 'Enter',
            action: () => handleLoginToAccount()
        },
    ];

    const getBrokerActionMenuItems = (target: BrokerMenuTarget): ContextMenuItemConfig[] => [
        {
            label: 'Add another account',
            icon: <Icon name="user-plus" size="xs" />,
            action: () => handleAddAnotherAccount(target),
        },
    ];

    const indicatorScripts = useMemo(
        () => workspaceScripts.filter((script) => script.mode === 'indicator'),
        [workspaceScripts],
    );
    const strategyAndBotScripts = useMemo(
        () => workspaceScripts.filter((script) => script.mode === 'algo' || script.mode === 'strategy'),
        [workspaceScripts],
    );
    const { builtinCatalogGroups, builtinReadyCount } = useMemo(() => {
        const grouped = BUILTIN_CATALOG_CATEGORIES.map((cat) => ({
            ...cat,
            items: BUILTIN_INDICATOR_CATALOG.filter(
                (entry) => entry.categoryCode === cat.code && entry.status === 'native_ready',
            ),
        })).filter((cat) => cat.items.length > 0);
        const readyTotal = grouped.reduce((sum, group) => sum + group.items.length, 0);
        return { builtinCatalogGroups: grouped, builtinReadyCount: readyTotal };
    }, []);

    const openScriptInEditor = useCallback((script: WorkspaceScriptEntry, applyToChart = false) => {
        openNavigatorBottomDockTab('Script Editor');
        window.dispatchEvent(new CustomEvent('rtx:open-orrnn-script', {
            detail: {
                scriptId: script.scriptId,
                name: script.name,
                source: script.source,
                ...(applyToChart ? { applyToChart: true } : {}),
            },
        }));
    }, []);

    const handleAddBuiltInIndicator = useCallback((
        id: string,
        name: string,
        indicatorType: string,
        params: Record<string, string | number>,
    ) => {
        const activeTarget = getActiveChartCommandTarget();
        commandBus.dispatch({
            type: 'ADD_INDICATOR',
            payload: {
                id: `${id}-${Date.now()}`,
                name,
                indicatorType,
                params,
                targetContextId: activeTarget.targetContextId,
                symbol: activeTarget.symbol,
            },
        });
    }, []);

    const attachBuiltinCatalogIndicator = useCallback(async (entry: BuiltinIndicatorCatalogEntry) => {
        const bridge = getActiveChartIndicatorBridge();
        if (!bridge) {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                detail: { message: 'Open a chart first to attach an indicator.', type: 'error' },
            }));
            return;
        }
        try {
            let rx5Bytes = entry.hasNativeRx5 ? await loadBuiltinRx5Bytes(entry.id) : null;
            if (!rx5Bytes || rx5Bytes.byteLength === 0) {
                const source = await loadBuiltinIndicatorSource(entry.id);
                if (!source) {
                    throw new Error(`No indicator source available for ${entry.name}.`);
                }
                const { compileOrrnnSource } = await import('../../features/orrnn-editor/orrnnCompilerCore');
                const compiled = compileOrrnnSource(source, {
                    scriptId: entry.scriptId || getBuiltinScriptId(entry.id),
                    authorId: 'orrnn-builtin',
                });
                if (!compiled.ok || !compiled.rx5Bytes) {
                    throw new Error(compiled.diagnostics[0]?.message || `Failed to compile ${entry.name}.`);
                }
                rx5Bytes = compiled.rx5Bytes;
            }
            const targetSymbol = (bridge.getSymbol() || 'EURUSD').trim().toUpperCase() || 'EURUSD';
            const targetTimeframe = (bridge.getTimeframe() || 'M1').trim() || 'M1';
            const scriptId = entry.scriptId || getBuiltinScriptId(entry.id);
            await bridge.getOrrnnHost().addOrReplaceIndicator({
                instanceId: deriveIndicatorInstanceUuid(scriptId, targetSymbol),
                scriptId,
                rx5Bytes,
                symbol: targetSymbol,
                timeframe: targetTimeframe,
            });
        } catch (err) {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                detail: {
                    message: err instanceof Error ? err.message : `Failed to attach ${entry.name}.`,
                    type: 'error',
                },
            }));
        }
    }, []);

    const openBuiltInIndicatorProperties = useCallback((
        id: string,
        name: string,
        indicatorType: string,
        params: Record<string, string | number>,
    ) => {
        const activeTarget = getActiveChartCommandTarget();
        indicatorPropsEditor.openAttachBuiltIn({
            id: `${id}-${Date.now()}`,
            name,
            indicatorType,
            parameters: params,
            targetContextId: activeTarget.targetContextId,
            symbol: activeTarget.symbol,
        });
    }, [indicatorPropsEditor]);

    const openCatalogIndicatorProperties = useCallback(async (entry: BuiltinIndicatorCatalogEntry) => {
        const scriptId = entry.scriptId || getBuiltinScriptId(entry.id);
        await indicatorPropsEditor.openAttachOrrnn({
            kind: 'catalog',
            id: entry.id,
            scriptId,
            name: entry.name,
            category: entry.category,
            description: entry.description,
            rx5Loader: entry.hasNativeRx5 ? () => loadBuiltinRx5Bytes(entry.id) : undefined,
            sourceLoader: () => loadBuiltinIndicatorSource(entry.id),
        });
    }, [indicatorPropsEditor]);

    const buildBuiltInTreeContextItems = useCallback((
        id: string,
        name: string,
        indicatorType: string,
        params: Record<string, string | number>,
    ): ContextMenuItemConfig[] => [
        {
            label: 'Attach to Chart',
            icon: <Play size={12} />,
            action: () => handleAddBuiltInIndicator(id, name, indicatorType, params),
        },
        {
            label: 'Properties...',
            icon: <SlidersHorizontal size={12} />,
            action: () => openBuiltInIndicatorProperties(id, name, indicatorType, params),
        },
    ], [handleAddBuiltInIndicator, openBuiltInIndicatorProperties]);

    const buildCatalogTreeContextItems = useCallback((
        entry: BuiltinIndicatorCatalogEntry,
    ): ContextMenuItemConfig[] => [
        {
            label: 'Attach to Chart',
            icon: <Play size={12} />,
            action: () => void attachBuiltinCatalogIndicator(entry),
        },
        {
            label: 'Properties...',
            icon: <SlidersHorizontal size={12} />,
            action: () => void openCatalogIndicatorProperties(entry),
        },
    ], [attachBuiltinCatalogIndicator, openCatalogIndicatorProperties]);

    const resolveScriptRx5Bytes = useCallback(async (script: WorkspaceScriptEntry): Promise<Uint8Array | null> => {
        const localFolder = script.localFolder ?? folderForScriptMode(script.mode);
        const localBytes = await readLocalRx5Bytes(localFolder, script.name).catch(() => null);
        if (localBytes && localBytes.byteLength > 0) {
            return localBytes;
        }
        if (script.synced && script.rx5Sha256 && syncClientRef.current) {
            try {
                const remoteBytes = await syncClientRef.current.fetchScriptRx5(script.scriptId);
                if (remoteBytes && remoteBytes.byteLength > 0) {
                    return remoteBytes;
                }
            } catch {
                // Fall back to local compilation if remote fetch fails.
            }
        }
        if (!script.source.trim()) {
            return null;
        }
        const { compileOrrnnSource } = await import('../../features/orrnn-editor/orrnnCompilerCore');
        const compiled = compileOrrnnSource(script.source, {
            scriptId: script.scriptId,
            version: `${script.version}.0.0`,
        });
        if (!compiled.ok || !compiled.rx5Bytes) {
            return null;
        }
        if (script.mode === 'algo') {
            const signedPkg = await signRx5PackageBytes(compiled.rx5Bytes);
            return signedPkg.rx5Bytes;
        }
        return compiled.rx5Bytes;
    }, []);

    const attachIndicatorFast = useCallback(async (
        script: WorkspaceScriptEntry,
        options?: {
            inputs?: Record<string, number | boolean | string>;
            visible?: boolean;
            rx5Bytes?: Uint8Array;
        },
    ) => {
        const bridge = getActiveChartIndicatorBridge();
        if (!bridge) {
            openScriptInEditor(script, true);
            return;
        }
        try {
            const rx5Bytes = options?.rx5Bytes ?? await resolveScriptRx5Bytes(script);
            if (!rx5Bytes) {
                openScriptInEditor(script);
                return;
            }
            const targetSymbol = bridge.getSymbol() || 'EURUSD';
            const targetTimeframe = bridge.getTimeframe() || 'M1';
            const instanceId = deriveIndicatorInstanceUuid(script.scriptId, targetSymbol);
            await bridge.getOrrnnHost().addOrReplaceIndicator({
                instanceId,
                scriptId: script.scriptId,
                rx5Bytes,
                symbol: targetSymbol,
                timeframe: targetTimeframe,
                ...(options?.inputs ? { inputs: options.inputs } : {}),
                ...(options?.visible !== undefined ? { visible: options.visible } : {}),
            });
        } catch (err) {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                detail: {
                    message: err instanceof Error ? err.message : 'Failed to attach indicator to chart.',
                    type: 'error',
                },
            }));
        }
    }, [openScriptInEditor, resolveScriptRx5Bytes]);

    const openIndicatorProperties = useCallback(async (script: WorkspaceScriptEntry) => {
        try {
            const rx5Bytes = await resolveScriptRx5Bytes(script);
            if (!rx5Bytes || rx5Bytes.byteLength === 0) {
                openScriptInEditor(script);
                return;
            }
            let manifest: StrategyManifestLike;
            try {
                const decoded = await decodeAndVerifyRx5Async(rx5Bytes, { rejectServerOnly: false });
                manifest = decoded.manifest;
                const decodedTitle = decoded.manifest.title?.trim();
                if (decodedTitle) {
                    setManifestTitlesByScriptId((prev) => (
                        prev[script.scriptId] === decodedTitle ? prev : { ...prev, [script.scriptId]: decodedTitle }
                    ));
                }
            } catch {
                manifest = buildFallbackRx5Manifest(
                    script.scriptId,
                    manifestTitlesByScriptId[script.scriptId] || script.name,
                    'indicator',
                    `${script.version}.0.0`,
                );
            }
            const bridge = getActiveChartIndicatorBridge();
            const target = getActiveChartCommandTarget();
            const targetSymbol = (target.symbol || bridge?.getSymbol?.() || 'EURUSD').trim().toUpperCase() || 'EURUSD';
            const targetTimeframe = (target.timeframe || bridge?.getTimeframe?.() || 'M1').trim() || 'M1';
            const derivedId = deriveIndicatorInstanceUuid(script.scriptId, targetSymbol);
            const existing = bridge?.getOrrnnHost?.().getIndicators().find(
                (entry) => entry.scriptId === script.scriptId || entry.instanceId === derivedId,
            );
            setStrategyPropsWarning(null);
            setStrategyPropsConfirmedSignature(null);
            setStrategyPropsModal({
                kind: 'attach-indicator',
                script,
                manifest,
                rx5Bytes,
                symbol: targetSymbol,
                timeframe: targetTimeframe,
                initialValues: existing?.inputs,
                initialVisible: existing?.visible ?? true,
                availableSymbols: getNavigatorAvailableSymbols(),
            });
        } catch (err) {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                detail: {
                    message: err instanceof Error ? err.message : 'Failed to open indicator properties.',
                    type: 'error',
                },
            }));
        }
    }, [manifestTitlesByScriptId, openScriptInEditor, resolveScriptRx5Bytes]);

    const handleRemoveCustomIndicator = useCallback(async (script: WorkspaceScriptEntry) => {
        const bridge = getActiveChartIndicatorBridge();
        if (!bridge) return;
        const host = bridge.getOrrnnHost();
        const targetSymbol = bridge.getSymbol() || 'EURUSD';
        const derivedId = deriveIndicatorInstanceUuid(script.scriptId, targetSymbol);
        const match = host.getIndicators().find(
            (entry) => entry.scriptId === script.scriptId || entry.instanceId === derivedId,
        );
        if (match) {
            await host.removeIndicator(match.instanceId);
        }
    }, []);

    const openBotProperties = useCallback(async (
        script: WorkspaceScriptEntry,
        defaultTarget: 'local' | 'server' = 'local',
    ) => {
        if (script.mode !== 'algo') {
            openScriptInEditor(script);
            return;
        }
        try {
            let rx5Bytes = await readLocalRx5Bytes(folderForScriptMode('algo'), script.name).catch(() => null);
            let rx5Sha256 = script.rx5Sha256;
            let compiledManifest: Rx5Manifest | null = null;
            if (!rx5Bytes || rx5Bytes.byteLength === 0) {
                if (script.source.trim()) {
                    const { compileOrrnnSource } = await import('../../features/orrnn-editor/orrnnCompilerCore');
                    const compiled = compileOrrnnSource(script.source, {
                        scriptId: script.scriptId,
                        version: `${script.version}.0.0`,
                    });
                    if (!compiled.ok || !compiled.rx5Bytes) {
                        openScriptInEditor(script);
                        return;
                    }
                    compiledManifest = compiled.manifest ?? null;
                    const signedPkg = await signRx5PackageBytes(compiled.rx5Bytes);
                    rx5Bytes = signedPkg.rx5Bytes;
                    rx5Sha256 = signedPkg.rx5Sha256;
                } else if (script.synced && script.rx5Sha256 && syncClientRef.current) {
                    rx5Bytes = await syncClientRef.current.fetchScriptRx5(script.scriptId).catch(() => null);
                }
            }
            if (!rx5Bytes || rx5Bytes.byteLength === 0) {
                openScriptInEditor(script);
                return;
            }

            let manifest: StrategyManifestLike;
            try {
                const decoded = await decodeAndVerifyRx5Async(rx5Bytes, { rejectServerOnly: false });
                manifest = decoded.manifest;
                const decodedTitle = decoded.manifest.title?.trim();
                if (decodedTitle) {
                    setManifestTitlesByScriptId((prev) => (
                        prev[script.scriptId] === decodedTitle ? prev : { ...prev, [script.scriptId]: decodedTitle }
                    ));
                }
            } catch {
                manifest = compiledManifest ?? buildFallbackRx5Manifest(
                    script.scriptId,
                    manifestTitlesByScriptId[script.scriptId] || script.name,
                    script.mode,
                    `${script.version}.0.0`,
                );
            }

            const target = getActiveChartCommandTarget();
            const bridge = (target.targetContextId ? getChartIndicatorBridge(target.targetContextId) : null)
                ?? getActiveChartIndicatorBridge();
            const contextId = target.targetContextId || bridge?.contextId || 'active-chart';
            const targetSymbol = (target.symbol || bridge?.getSymbol?.() || 'EURUSD').trim().toUpperCase() || 'EURUSD';
            const targetTimeframe = (target.timeframe || bridge?.getTimeframe?.() || 'M1').trim() || 'M1';
            const warmupBars = extractNavigatorWarmupBars(bridge);
            const persisted = loadPersistedBotSettings(script.scriptId, targetSymbol);

            setStrategyPropsWarning(null);
            setStrategyPropsConfirmedSignature(null);
            setStrategyPropsModal({
                kind: 'attach-bot',
                script,
                manifest,
                rx5Bytes,
                rx5Sha256,
                contextId,
                symbol: targetSymbol,
                timeframe: targetTimeframe,
                executionTarget: defaultTarget,
                initialValues: persisted?.inputs,
                initialAllowLiveTrading: persisted?.allowLiveTrading ?? true,
                initialVisible: persisted?.visible ?? true,
                initialAllowedTimeframes: persisted?.allowedTimeframes,
                openPositionsCount: getNavigatorOpenPositionsCount(targetSymbol),
                availableSymbols: getNavigatorAvailableSymbols(),
                warmupBars,
            });
        } catch (err) {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                detail: {
                    message: err instanceof Error ? err.message : 'Failed to open Algo properties.',
                    type: 'error',
                },
            }));
        }
    }, [manifestTitlesByScriptId, openScriptInEditor]);

    const openEditLocalBotProperties = useCallback((localBot: LocalAttachedBotState) => {
        const botKey = getLocalBotKey(localBot);
        const manifest = localAlgoRunner.getBotManifest(botKey)
            ?? localAlgoRunner.getBotManifest(localBot.contextId, localBot.symbol)
            ?? buildFallbackRx5Manifest(localBot.scriptId, localBot.manifestTitle || localBot.name, 'algo');
        const currentInputs = localAlgoRunner.getBotInputs(botKey)
            ?? localAlgoRunner.getBotInputs(localBot.contextId, localBot.symbol)
            ?? localBot.inputs
            ?? {};
        setStrategyPropsWarning(null);
        setStrategyPropsConfirmedSignature(null);
        setStrategyPropsModal({
            kind: 'edit-local-bot',
            botKey,
            bot: localBot,
            manifest,
            symbol: localBot.symbol,
            timeframe: localBot.timeframe,
            initialValues: currentInputs,
            initialAllowLiveTrading: localBot.allowLiveTrading,
            initialVisible: localBot.visible,
            initialAllowedTimeframes: localBot.allowedTimeframes,
            openPositionsCount: getNavigatorOpenPositionsCount(localBot.symbol),
            availableSymbols: getNavigatorAvailableSymbols(),
        });
    }, []);

    const handleDeployScriptAsBot = useCallback(async (
        script: WorkspaceScriptEntry,
        inputs?: Record<string, number | boolean | string>,
    ) => {
        if (script.mode !== 'algo') {
            openScriptInEditor(script);
            return;
        }
        try {
            const bridge = getActiveChartIndicatorBridge();
            const target = getActiveChartCommandTarget();
            const targetSymbol = (target.symbol || bridge?.getSymbol() || 'EURUSD').trim().toUpperCase() || 'EURUSD';
            const targetTimeframe = (target.timeframe || bridge?.getTimeframe() || 'M1').trim() || 'M1';

            let rx5Sha256 = script.rx5Sha256;
            if (!script.synced || !rx5Sha256) {
                const { compileOrrnnSource } = await import('../../features/orrnn-editor/orrnnCompilerCore');
                const compiled = compileOrrnnSource(script.source, {
                    scriptId: script.scriptId,
                    version: `${script.version}.0.0`,
                });
                if (!compiled.ok || !compiled.rx5Bytes || !compiled.manifest) {
                    openScriptInEditor(script);
                    return;
                }
                const signedPkg = await signRx5PackageBytes(compiled.rx5Bytes);
                if (syncClientRef.current) {
                    const rx5Base64 = uint8ToBase64(signedPkg.rx5Bytes);
                    await syncClientRef.current.upsertScript({
                        script_id: script.scriptId,
                        broker_id: '',
                        account_login: 0,
                        name: script.name,
                        mode: compiled.manifest.mode,
                        source_orrnn: script.source,
                        rx5_sha256: signedPkg.rx5Sha256,
                        rx5_base64: rx5Base64,
                        rx5_bytes_b64: rx5Base64,
                        manifest: compiled.manifest,
                        version: script.version,
                        base_version: script.synced ? script.version : undefined,
                    });
                }
                rx5Sha256 = signedPkg.rx5Sha256;
            }

            await liveBotsService.upsertBot(createScriptUuid(), {
                script_id: script.scriptId,
                rx5_sha256: rx5Sha256,
                symbol: targetSymbol,
                timeframe: targetTimeframe,
                inputs_json: inputs ?? {},
                risk_limits_json: {
                    max_lots: 1.0,
                    max_daily_loss_pct: 5.0,
                    max_orders_per_min: 30,
                    allowed_symbols: [targetSymbol],
                },
                magic_number: deriveNavigatorBotMagicNumber(script.scriptId, targetSymbol),
                base_entity_rev: 0,
            });
            window.dispatchEvent(new CustomEvent('rtx:live-bots-refresh'));
            openNavigatorBottomDockTab('Live Bots');
        } catch (err) {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                detail: {
                    message: err instanceof Error ? err.message : 'Failed to deploy bot.',
                    type: 'error',
                },
            }));
        }
    }, [openScriptInEditor]);

    const handleConfirmStrategyProperties = useCallback(async (payload: StrategyPropertiesResult) => {
        if (!strategyPropsModal) return;
        setStrategyPropsSubmitting(true);
        try {
            if (strategyPropsModal.kind === 'attach-bot') {
                if (payload.executionTarget === 'server') {
                    await handleDeployScriptAsBot(strategyPropsModal.script, payload.inputs);
                    setStrategyPropsModal(null);
                    setStrategyPropsWarning(null);
                    setStrategyPropsConfirmedSignature(null);
                    return;
                }
                const displayName = strategyPropsModal.manifest.title?.trim() || strategyPropsModal.script.name;
                await localAlgoRunner.attachBot({
                    contextId: strategyPropsModal.contextId,
                    scriptId: strategyPropsModal.script.scriptId,
                    name: displayName,
                    symbol: strategyPropsModal.symbol,
                    timeframe: strategyPropsModal.timeframe,
                    rx5Bytes: strategyPropsModal.rx5Bytes,
                    rx5Sha256: strategyPropsModal.rx5Sha256 || undefined,
                    inputs: payload.inputs,
                    allowLiveTrading: payload.allowLiveTrading,
                    visible: payload.visible,
                    allowedTimeframes: payload.allowedTimeframes,
                    warmupBars: strategyPropsModal.warmupBars,
                });
                const algoEnabled = useSettingsStore.getState().automation.enableStrategies;
                window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                    detail: {
                        message: algoEnabled
                            ? `Running '${displayName}' locally on ${strategyPropsModal.symbol} ${strategyPropsModal.timeframe} (Local · Chart).`
                            : `Running '${displayName}' locally on ${strategyPropsModal.symbol} ${strategyPropsModal.timeframe} (Algo Trading is OFF — click Algo Trading in Top Toolbar to enable orders).`,
                        type: algoEnabled ? 'success' : 'info',
                    },
                }));
                setStrategyPropsModal(null);
                setStrategyPropsWarning(null);
                setStrategyPropsConfirmedSignature(null);
                return;
            }

            if (strategyPropsModal.kind === 'edit-local-bot') {
                const payloadSig = JSON.stringify({
                    inputs: payload.inputs,
                    allowLiveTrading: payload.allowLiveTrading,
                    visible: payload.visible,
                    allowedTimeframes: payload.allowedTimeframes,
                });
                const confirmedUnsafe = strategyPropsConfirmedSignature === payloadSig;
                const result = await localAlgoRunner.updateBotInputs(strategyPropsModal.botKey, payload.inputs, {
                    symbol: strategyPropsModal.symbol,
                    allowLiveTrading: payload.allowLiveTrading,
                    visible: payload.visible,
                    allowedTimeframes: payload.allowedTimeframes,
                    forceApplyWithOpenPositions: confirmedUnsafe,
                });
                if (!result.ok) {
                    if (result.unsafeReasons && result.unsafeReasons.length > 0) {
                        setStrategyPropsConfirmedSignature(payloadSig);
                        setStrategyPropsWarning(
                            `${result.unsafeReasons.join(' • ')} — Click OK again to confirm and apply anyway.`,
                        );
                        return;
                    }
                    setStrategyPropsWarning(result.error || 'Failed to update Algo properties.');
                    return;
                }
                setStrategyPropsModal(null);
                setStrategyPropsWarning(null);
                setStrategyPropsConfirmedSignature(null);
                return;
            }

            if (strategyPropsModal.kind === 'attach-indicator') {
                await attachIndicatorFast(strategyPropsModal.script, {
                    inputs: payload.inputs,
                    visible: payload.visible,
                    rx5Bytes: strategyPropsModal.rx5Bytes,
                });
                setStrategyPropsModal(null);
                setStrategyPropsWarning(null);
                setStrategyPropsConfirmedSignature(null);
            }
        } catch (err) {
            setStrategyPropsWarning(err instanceof Error ? err.message : 'Failed to apply Algo properties.');
        } finally {
            setStrategyPropsSubmitting(false);
        }
    }, [attachIndicatorFast, handleDeployScriptAsBot, strategyPropsConfirmedSignature, strategyPropsModal]);

    const handleDeleteLocalScript = useCallback(async (script: WorkspaceScriptEntry) => {
        const folder = script.localFolder ?? folderForScriptMode(script.mode);
        await deleteLocalOrrnnScript(folder, script.name).catch(() => false);
        setLocalScripts((prev) =>
            prev.filter((entry) => !(entry.folder === folder && entry.name.trim().toLowerCase() === script.name.trim().toLowerCase())),
        );
    }, []);

    const handleDownloadRx5 = useCallback(async (script: WorkspaceScriptEntry) => {
        const rx5Bytes = await resolveScriptRx5Bytes(script);
        if (!rx5Bytes || typeof document === 'undefined' || typeof URL === 'undefined') return;
        const safeName = script.name.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'script';
        const blob = new Blob([new Uint8Array(rx5Bytes)], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${safeName}.rx5`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }, [resolveScriptRx5Bytes]);

    const openScriptContextMenu = useCallback((
        event: React.MouseEvent<HTMLDivElement>,
        items: ContextMenuItemConfig[],
    ) => {
        event.preventDefault();
        event.stopPropagation();
        setBrokerActionMenu(null);
        setScriptActionMenu({
            position: { x: event.clientX, y: event.clientY },
            items,
            scopeKey: menuScopeKey,
        });
    }, [menuScopeKey]);

    const buildIndicatorContextItems = useCallback((script: WorkspaceScriptEntry): ContextMenuItemConfig[] => {
        const bridge = getActiveChartIndicatorBridge();
        const isAttached = Boolean(
            bridge?.getOrrnnHost?.().getIndicators().some(
                (entry) => (
                    entry.scriptId === script.scriptId
                    || entry.instanceId === deriveIndicatorInstanceUuid(script.scriptId, bridge.getSymbol() || 'EURUSD')
                ),
            ),
        );
        return [
            {
                label: 'Attach to Chart',
                icon: <Play size={12} />,
                action: () => void attachIndicatorFast(script),
            },
            {
                label: 'Properties...',
                icon: <SlidersHorizontal size={12} />,
                action: () => void openIndicatorProperties(script),
            },
            {
                label: 'Remove from Chart',
                icon: <Trash2 size={12} />,
                disabled: !isAttached,
                action: () => void handleRemoveCustomIndicator(script),
            },
            { divider: true },
            {
                label: 'Edit in Script Editor',
                icon: <Code2 size={12} />,
                action: () => openScriptInEditor(script),
            },
            {
                label: 'Open Data Folder',
                icon: <FolderOpen size={12} />,
                action: () => void openLocalDataFolder('Indicators'),
            },
            {
                label: 'Download .rx5',
                icon: <Download size={12} />,
                action: () => void handleDownloadRx5(script),
            },
            ...(script.localFolder
                ? [{
                    label: 'Delete Local File',
                    icon: <Trash2 size={12} />,
                    action: () => void handleDeleteLocalScript(script),
                }]
                : []),
        ];
    }, [attachIndicatorFast, handleDeleteLocalScript, handleDownloadRx5, handleRemoveCustomIndicator, openIndicatorProperties, openScriptInEditor]);

    const buildBotScriptContextItems = useCallback((script: WorkspaceScriptEntry): ContextMenuItemConfig[] => {
        const activeTarget = getActiveChartCommandTarget();
        const activeBridge = (activeTarget.targetContextId ? getChartIndicatorBridge(activeTarget.targetContextId) : null)
            ?? getActiveChartIndicatorBridge();
        const activeContextId = activeTarget.targetContextId || activeBridge?.contextId || 'active-chart';
        const targetSymbol = String(activeBridge?.getSymbol?.() || '').trim();
        const targetSymbolUpper = targetSymbol.toUpperCase();
        const runnerLookup = localAlgoRunner as unknown as MultiTabLocalRunner;
        const attachedOnChart =
            runnerLookup.getAttachedBot?.(activeContextId, targetSymbol || undefined)
            ?? localAttachedBots.find((bot) => (
                bot.contextId === activeContextId
                && (!targetSymbolUpper || String(bot.symbol || '').toUpperCase() === targetSymbolUpper)
            ))
            ?? null;
        const isAttachedOnChart = Boolean(
            attachedOnChart && (
                attachedOnChart.scriptId === script.scriptId
                || attachedOnChart.name.trim().toLowerCase() === script.name.trim().toLowerCase()
            ),
        );
        const targetFolder = script.mode === 'strategy' ? 'Strategies' : 'Experts';

        return [
            ...(script.mode === 'algo'
                ? [
                    ...(isAttachedOnChart && attachedOnChart
                        ? [
                            {
                                label: 'Properties...',
                                icon: <SlidersHorizontal size={12} />,
                                action: () => openEditLocalBotProperties(attachedOnChart),
                            },
                            {
                                label: 'Stop Local Bot on Chart',
                                icon: <Square size={12} />,
                                action: () => {
                                    runnerLookup.detachBot(activeContextId, targetSymbol || undefined);
                                },
                            },
                        ]
                        : [
                            {
                                label: 'Run Locally on Chart',
                                icon: <Play size={12} />,
                                action: () => void openBotProperties(script, 'local'),
                            },
                            {
                                label: 'Properties...',
                                icon: <SlidersHorizontal size={12} />,
                                action: () => void openBotProperties(script, 'local'),
                            },
                        ]),
                    {
                        label: 'Deploy to Server (24/7)',
                        icon: <Bot size={12} />,
                        action: () => void handleDeployScriptAsBot(script),
                    },
                    { divider: true } as ContextMenuItemConfig,
                ]
                : []),
            {
                label: 'Edit in Script Editor',
                icon: <Code2 size={12} />,
                action: () => openScriptInEditor(script),
            },
            {
                label: 'Open Data Folder',
                icon: <FolderOpen size={12} />,
                action: () => void openLocalDataFolder(targetFolder),
            },
            {
                label: 'Download .rx5',
                icon: <Download size={12} />,
                action: () => void handleDownloadRx5(script),
            },
            ...(script.localFolder
                ? [{
                    label: 'Delete Local File',
                    icon: <Trash2 size={12} />,
                    action: () => void handleDeleteLocalScript(script),
                }]
                : []),
        ];
    }, [handleDeleteLocalScript, handleDeployScriptAsBot, handleDownloadRx5, localAttachedBots, openBotProperties, openEditLocalBotProperties, openScriptInEditor]);

    const showLoggedOutLoginRow = !isAuthenticated && visibleAccounts.length > 0;
    const loginRowIcon = (
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" className="inline-block flex-shrink-0">
            <circle cx="8" cy="5" r="3" fill="#71717a" stroke="none" />
            <path d="M2 14c0-3 2.5-5 6-5s6 2 6 5" fill="#71717a" stroke="none" />
        </svg>
    );

    const placeholderLogoTarget = getLogoTarget(placeholderServer);
    const placeholderLogoInfo = logoFor(placeholderServer);
    const placeholderDisplayLabel = placeholderLogoInfo.brokerName || brokerDisplayName(placeholderServer);
    const placeholderBrokerTarget: BrokerMenuTarget = {
        serverName: placeholderServer,
        displayLabel: placeholderDisplayLabel,
        brokerId: placeholderLogoTarget.brokerId,
        serverUrl: placeholderLogoTarget.serverUrl,
    };

    return (
        <div className="navigator-panel flex flex-col h-full min-w-0 min-h-0 overflow-hidden bg-[#131316] text-zinc-100 select-none border-r border-zinc-700">
            <div className="navigator-panel__body flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden p-1 scrollbar-thin scrollbar-thumb-zinc-700">
                {/* Accounts */}
                <ContextMenu key={`${sessionScope}:${isAuthenticated}:${accountId}`} items={getGeneralAccountContextMenuItems()} variant="theme">
                    <TreeItem label={tr("Accounts")} icon={<Icon name="user" size="sm" />} defaultOpen>
                        {serverGroups.map(({ serverName, displayLabel, brokerId, serverUrl, logoInfo, accounts: accountsInServer }, sIdx) => {
                            const isLastServer = sIdx === serverGroups.length - 1 && visibleAccounts.length > 0 && !showLoggedOutLoginRow;
                            const brokerTarget: BrokerMenuTarget = { serverName, displayLabel, brokerId, serverUrl };
                            return (
                                <TreeItem
                                    key={displayLabel.toLowerCase() || serverName}
                                    label={displayLabel}
                                    icon={<BrokerServerIcon serverName={serverName} logoInfo={logoInfo} />}
                                    defaultOpen
                                    isLast={isLastServer}
                                    tooltip={tr("Double-click to add another account")}
                                    onItemDoubleClick={(event) => openBrokerActionMenu(event, brokerTarget)}
                                    onContextMenu={(event) => openBrokerActionMenu(event, brokerTarget)}
                                >
                                    {accountsInServer.map((acc, aIdx) => {
                                        const isActive = isAccountActive(acc);
                                        const isLastAccount = aIdx === accountsInServer.length - 1;
                                        const isSwitching = !isActive && switchingLogin === acc.login;
                                        const accountType = resolveDisplayAccountType(acc);
                                        // Only show name if it's different from login number
                                        const displayName = acc.name && acc.name !== acc.login.toString()
                                            ? `${acc.login}: ${acc.name}`
                                            : `${acc.login}`;
                                        return (
                                            <ContextMenu key={accountKey(acc)} items={getAccountContextMenuItems(acc)} variant="theme">
                                                <TreeItem
                                                    label={isSwitching ? tr("{{value0}} (switching...)", { value0: displayName }) : tr(displayName)}
                                                    icon={<AccountIcon isActive={isActive} accountType={accountType} />}
                                                    isLast={isLastAccount}
                                                    isFavorite={acc.isFavorite}
                                                    accountActive={isActive}
                                                    accountType={accountType}
                                                    hint={isOutsideCurrentDeployment(acc) ? tr('other server') : undefined}
                                                    onItemClick={isAuthenticated ? undefined : () => openLoginForSavedAccount(acc)}
                                                    onItemDoubleClick={() => {
                                                        void handleSwitchAccount(acc);
                                                    }}
                                                />
                                            </ContextMenu>
                                        );
                                    })}
                                </TreeItem>
                            );
                        })}

                        {/* Add Account Placeholder if empty */}
                        {visibleAccounts.length === 0 && (
                            <TreeItem
                                label={placeholderDisplayLabel}
                                icon={
                                    <BrokerServerIcon
                                        serverName={placeholderServer}
                                        logoInfo={placeholderLogoInfo}
                                        muted
                                    />
                                }
                                defaultOpen
                                isLast
                                tooltip={tr("Double-click to add another account")}
                                onItemDoubleClick={(event) => openBrokerActionMenu(event, placeholderBrokerTarget)}
                                onContextMenu={(event) => openBrokerActionMenu(event, placeholderBrokerTarget)}
                            >
                                <TreeItem
                                    label={tr("Click to login...")}
                                    icon={loginRowIcon}
                                    isLast
                                    onItemClick={() => handleLoginToAccount()}
                                />
                            </TreeItem>
                        )}

                        {/* Logged out with saved accounts listed: keep the login entry under the list. */}
                        {showLoggedOutLoginRow && (
                            <TreeItem
                                label={tr("Click to login...")}
                                icon={loginRowIcon}
                                isLast
                                onItemClick={() => handleLoginToAccount()}
                            />
                        )}
                    </TreeItem>
                </ContextMenu>

                <section aria-label={tr('Favorites')}>
                    <TreeItem label={tr('Favorites')} icon={<Icon name="star" size="sm" className="text-amber-400" />} defaultOpen>
                        {favoriteAccounts.length === 0 ? (
                            <p className="px-5 py-2 text-[12px] text-[var(--text-secondary)]">{tr('No favorite accounts yet')}</p>
                        ) : favoriteAccounts.map((acc, index) => {
                            const isActive = isAccountActive(acc);
                            return (
                                <ContextMenu key={`${sessionScope}:${accountKey(acc)}`} items={getAccountContextMenuItems(acc)} variant="theme">
                                    <TreeItem
                                        label={`${acc.login}${acc.name && acc.name !== String(acc.login) ? `: ${acc.name}` : ''} · ${logoFor(acc.server, acc).brokerName || brokerDisplayName(acc.server)}`}
                                        icon={<AccountIcon isActive={isActive} accountType={resolveDisplayAccountType(acc)} />}
                                        isFavorite
                                        accountActive={isActive}
                                        isLast={index === favoriteAccounts.length - 1}
                                        onItemClick={() => {
                                            if (!isActive) {
                                                if (isAuthenticated) {
                                                    void handleSwitchAccount(acc);
                                                } else {
                                                    handleLoginToAccount(acc);
                                                }
                                            }
                                        }}
                                        onItemDoubleClick={() => {
                                            if (!isActive) {
                                                if (isAuthenticated) {
                                                    void handleSwitchAccount(acc);
                                                } else {
                                                    handleLoginToAccount(acc);
                                                }
                                            }
                                        }}
                                    />
                                </ContextMenu>
                            );
                        })}
                    </TreeItem>
                </section>

                {/* Indicators */}
                <TreeItem label={tr("Indicators")} icon={<Icon name="trending-up" size="sm" />} defaultOpen>
                    <TreeItem label={tr("Trend")} icon={<Icon name="folder" size="sm" className="text-amber-300" />}>
                        <TreeItem
                            label={tr("Moving Average")}
                            icon={<Icon name="trending-up" size="sm" />}
                            tooltip={tr("Double-click to add to active chart · right-click for Properties")}
                            onItemDoubleClick={() => handleAddBuiltInIndicator('ma', 'Moving Average', 'ma', { period: 20, type: 'SMA' })}
                            onContextMenu={(event) => openScriptContextMenu(event, buildBuiltInTreeContextItems('ma', 'Moving Average', 'ma', { period: 20, type: 'SMA' }))}
                        />
                        <TreeItem
                            label={tr("Bollinger Bands")}
                            icon={<Icon name="trending-up" size="sm" />}
                            isLast
                            tooltip={tr("Double-click to add to active chart · right-click for Properties")}
                            onItemDoubleClick={() => handleAddBuiltInIndicator('bb', 'Bollinger Bands', 'bb', { period: 20, deviation: 2 })}
                            onContextMenu={(event) => openScriptContextMenu(event, buildBuiltInTreeContextItems('bb', 'Bollinger Bands', 'bb', { period: 20, deviation: 2 }))}
                        />
                    </TreeItem>
                    <TreeItem label={tr("Oscillators")} icon={<Icon name="folder" size="sm" className="text-amber-300" />}>
                        <TreeItem
                            label={tr("RSI")}
                            icon={<Icon name="trending-up" size="sm" />}
                            tooltip={tr("Double-click to add to active chart · right-click for Properties")}
                            onItemDoubleClick={() => handleAddBuiltInIndicator('rsi', 'RSI', 'rsi', { period: 14 })}
                            onContextMenu={(event) => openScriptContextMenu(event, buildBuiltInTreeContextItems('rsi', 'RSI', 'rsi', { period: 14 }))}
                        />
                        <TreeItem
                            label={tr("MACD")}
                            icon={<Icon name="trending-up" size="sm" />}
                            tooltip={tr("Double-click to add to active chart · right-click for Properties")}
                            onItemDoubleClick={() => handleAddBuiltInIndicator('macd', 'MACD', 'macd', { fast: 12, slow: 26, signal: 9 })}
                            onContextMenu={(event) => openScriptContextMenu(event, buildBuiltInTreeContextItems('macd', 'MACD', 'macd', { fast: 12, slow: 26, signal: 9 }))}
                        />
                        <TreeItem
                            label={tr("Stochastic")}
                            icon={<Icon name="trending-up" size="sm" />}
                            isLast
                            tooltip={tr("Double-click to add to active chart")}
                            onItemDoubleClick={() => handleAddBuiltInIndicator('stochastic', 'Stochastic', 'stochastic', { kPeriod: 14, dPeriod: 3 })}
                        />
                    </TreeItem>
                    <TreeItem
                        label={tr(`Built-in Library (${builtinReadyCount})`)}
                        icon={<Icon name="folder" size="sm" className="text-teal-300" />}
                        tooltip={tr("Expand 12 native indicator categories — double-click any indicator to attach to active chart")}
                    >
                        <TreeItem
                            label={tr("Browse All & Search (Ctrl+I)...")}
                            icon={<Icon name="search" size="sm" className="text-sky-300" />}
                            tooltip={tr("Open full Indicator Library dialog")}
                            onItemClick={() => commandBus.dispatch({ type: 'OPEN_INDICATOR_LIST', payload: {} })}
                        />
                        {builtinCatalogGroups.map((group, groupIdx) => (
                            <TreeItem
                                key={group.code}
                                label={`${group.name} (${group.items.length})`}
                                icon={<Icon name="folder" size="sm" className="text-amber-300" />}
                                isLast={groupIdx === builtinCatalogGroups.length - 1}
                            >
                                {group.items.map((entry, itemIdx) => (
                                    <TreeItem
                                        key={entry.id}
                                        label={entry.name}
                                        icon={<Rx5FileIcon kind="indicator" compiled />}
                                        isLast={itemIdx === group.items.length - 1}
                                        tooltip={`${entry.description} — double-click to attach · right-click for Properties`}
                                        onItemDoubleClick={() => void attachBuiltinCatalogIndicator(entry)}
                                        onContextMenu={(event) => openScriptContextMenu(event, buildCatalogTreeContextItems(entry))}
                                    />
                                ))}
                            </TreeItem>
                        ))}
                    </TreeItem>
                    <TreeItem label="Custom (.rx5)" icon={<Icon name="folder" size="sm" className="text-sky-300" />} defaultOpen isLast>
                        {indicatorScripts.map((script, idx) => {
                            const isCompiled = Boolean(script.hasRx5 || (script.synced && script.rx5Sha256));
                            return (
                                <TreeItem
                                    key={script.scriptId}
                                    label={formatScriptTreeLabel(script, manifestTitlesByScriptId[script.scriptId])}
                                    icon={<Rx5FileIcon kind="indicator" compiled={isCompiled} />}
                                    badge={undefined}
                                    isLast={idx === indicatorScripts.length - 1}
                                    tooltip={isCompiled
                                        ? 'Compiled .rx5 indicator — double-click to attach to chart · right-click for Properties & options'
                                        : 'Starter template — double-click to compile & attach'}
                                    onItemDoubleClick={() => void attachIndicatorFast(script)}
                                    onContextMenu={(event) => openScriptContextMenu(event, buildIndicatorContextItems(script))}
                                />
                            );
                        })}
                    </TreeItem>
                </TreeItem>

                {/* Automated Strategies (.rx5 Bots & Strategies) */}
                <TreeItem label={tr("Automated Strategies")} icon={<Icon name="bot" size="sm" className="text-emerald-400" />} defaultOpen>
                    {strategyAndBotScripts.length === 0 ? (
                        <TreeItem
                            label={tr("Create New Bot...")}
                            icon={<Bot size={14} className="text-zinc-400" />}
                            isLast
                            tooltip="Open Script Editor to create a custom algo(...) bot"
                            onItemClick={() => openNavigatorBottomDockTab('Script Editor')}
                        />
                    ) : (
                        strategyAndBotScripts.map((script, idx) => {
                            const isCompiled = Boolean(script.hasRx5 || (script.synced && script.rx5Sha256));
                            return (
                                <TreeItem
                                    key={script.scriptId}
                                    label={formatScriptTreeLabel(script, manifestTitlesByScriptId[script.scriptId])}
                                    icon={<Rx5FileIcon kind={script.mode} compiled={isCompiled} />}
                                    badge={undefined}
                                    isLast={idx === strategyAndBotScripts.length - 1}
                                    tooltip={isCompiled
                                        ? 'Compiled .rx5 Algo — double-click to open Algo Properties & run locally on chart · right-click for options'
                                        : 'Algo script — double-click to compile, configure & run locally on chart'}
                                    onItemDoubleClick={() => void openBotProperties(script, 'local')}
                                    onContextMenu={(event) => openScriptContextMenu(event, buildBotScriptContextItems(script))}
                                />
                            );
                        })
                    )}
                </TreeItem>

                {/* Scripts */}
                <TreeItem label={tr("Scripts")} icon={<FileCode size={14} className="text-zinc-400" />} disabled>
                    <TreeItem label={tr("CloseAllPositions")} icon={<FileCode size={14} className="text-zinc-400" />} />
                    <TreeItem label={tr("CalculateLotSize")} icon={<FileCode size={14} className="text-zinc-400" />} isLast />
                </TreeItem>

                {/* Services */}
                <TreeItem label={tr("Services")} icon={<Icon name="zap" size="sm" className="text-zinc-400" />} defaultOpen disabled>
                    <TreeItem label={tr("Market")} icon={<Icon name="box" size="sm" className="text-zinc-400" />} />
                    <TreeItem label={tr("Signals")} icon={<Icon name="signal" size="sm" className="text-zinc-400" />} />
                    <TreeItem label={tr("Virtual Hosting")} icon={<Icon name="globe" size="sm" className="text-zinc-400" />} isLast />
                </TreeItem>

                {/* Live Algo Bots */}
                <TreeItem
                    label="Live Algo Bots"
                    icon={<Bot size={14} className="text-zinc-300" />}
                    defaultOpen
                    isLast
                >
                    {localAttachedBots.length === 0 && liveAlgoBots.length === 0 ? (
                        <TreeItem
                            label="Open Live Bots Monitor"
                            icon={<Activity size={14} className="text-zinc-300" />}
                            isLast
                            tooltip="Open Demo-only Live Algo Bots Monitor & e-Consent controls"
                            onItemClick={() => {
                                openNavigatorBottomDockTab('Live Bots');
                            }}
                        />
                    ) : (
                        <>
                            {localAttachedBots.map((localBot, idx) => (
                                <TreeItem
                                    key={`local-${getLocalBotKey(localBot)}-${localBot.scriptId}`}
                                    label={`${localBot.manifestTitle || localBot.name} (${localBot.symbol} ${localBot.timeframe} · Local · Chart)`}
                                    icon={(
                                        <Bot
                                            size={14}
                                            style={{
                                                color: algoTradingEnabled
                                                    ? 'var(--color-profit)'
                                                    : 'var(--color-warning)',
                                            }}
                                        />
                                    )}
                                    badge={<Rx5ModeTag mode="local" />}
                                    isLast={idx === localAttachedBots.length - 1 && liveAlgoBots.length === 0}
                                    tooltip={`${localBot.symbol} ${localBot.timeframe} · Local · Chart (${algoTradingEnabled ? 'Algo Trading ON' : 'Algo Trading OFF'}) — double-click for Properties · right-click for options`}
                                    onItemDoubleClick={() => openEditLocalBotProperties(localBot)}
                                    onContextMenu={(event) => openScriptContextMenu(event, [
                                        {
                                            label: 'Properties...',
                                            icon: <SlidersHorizontal size={12} />,
                                            action: () => openEditLocalBotProperties(localBot),
                                        },
                                        {
                                            label: 'Stop Local Bot',
                                            icon: <Square size={12} />,
                                            action: () => {
                                                localAlgoRunner.detachBot(getLocalBotKey(localBot));
                                            },
                                        },
                                    ])}
                                />
                            ))}
                            {liveAlgoBots.map((bot, idx) => (
                                <TreeItem
                                    key={bot.bot_id}
                                    label={`${bot.script_name} (${bot.symbol} · ${bot.status} · Server · 24/7)`}
                                    icon={(
                                        <Bot
                                            size={14}
                                            style={{
                                                color: bot.status === 'running'
                                                    ? 'var(--color-profit)'
                                                    : bot.status === 'killed'
                                                        ? 'var(--color-loss)'
                                                        : 'var(--color-warning)',
                                            }}
                                        />
                                    )}
                                    badge={<Rx5ModeTag mode="server" />}
                                    isLast={idx === liveAlgoBots.length - 1}
                                    tooltip={`${bot.symbol} ${bot.timeframe} · Server · 24/7 · Magic #${bot.magic_number} — click to open Live Bots Monitor · right-click to Start/Stop`}
                                    onItemClick={() => {
                                        openNavigatorBottomDockTab('Live Bots');
                                    }}
                                    onContextMenu={(event) => openScriptContextMenu(event, [
                                        {
                                            label: 'Open Live Bots Monitor',
                                            icon: <Activity size={12} />,
                                            action: () => openNavigatorBottomDockTab('Live Bots'),
                                        },
                                        ...(bot.status === 'stopped'
                                            ? [{
                                                label: 'Start Bot',
                                                icon: <Play size={12} />,
                                                action: () => {
                                                    void liveBotsService.startBot(bot.bot_id, bot.entity_rev)
                                                        .then(() => window.dispatchEvent(new CustomEvent('rtx:live-bots-refresh')))
                                                        .catch(() => openNavigatorBottomDockTab('Live Bots'));
                                                },
                                            }]
                                            : []),
                                        ...(bot.status === 'running'
                                            ? [{
                                                label: 'Stop Bot',
                                                icon: <Square size={12} />,
                                                action: () => {
                                                    void liveBotsService.stopBot(bot.bot_id, bot.entity_rev)
                                                        .then(() => window.dispatchEvent(new CustomEvent('rtx:live-bots-refresh')))
                                                        .catch(() => openNavigatorBottomDockTab('Live Bots'));
                                                },
                                            }]
                                            : []),
                                        ...(bot.status === 'stopped' || bot.status === 'killed'
                                            ? [{
                                                label: 'Remove Bot',
                                                icon: <Trash2 size={12} />,
                                                action: () => {
                                                    if (!window.confirm(`Remove server bot "${bot.script_name}" (${bot.symbol}) permanently?`)) return;
                                                    void liveBotsService.deleteBot(bot.bot_id, bot.entity_rev)
                                                        .then(() => window.dispatchEvent(new CustomEvent('rtx:live-bots-refresh')))
                                                        .catch(() => openNavigatorBottomDockTab('Live Bots'));
                                                },
                                            }]
                                            : []),
                                    ])}
                                />
                            ))}
                        </>
                    )}
                </TreeItem>
            </div>

            {activeBrokerActionMenu && (
                <ContextMenu
                    position={activeBrokerActionMenu.position}
                    onClose={() => setBrokerActionMenu(null)}
                    items={getBrokerActionMenuItems(activeBrokerActionMenu)}
                    variant="theme"
                />
            )}

            {activeScriptActionMenu && (
                <ContextMenu
                    position={activeScriptActionMenu.position}
                    onClose={() => setScriptActionMenu(null)}
                    items={activeScriptActionMenu.items}
                    variant="theme"
                />
            )}

            <RetainedLazyFeature active={openAccountDialogOpen}>
                <OpenAccountDialog
                    isOpen={openAccountDialogOpen}
                    onClose={() => setOpenAccountDialogOpen(false)}
                />
            </RetainedLazyFeature>

            <RetainedLazyFeature active={loginDialogOpen}>
            <LoginDialog
                isOpen={loginDialogOpen}
                onClose={() => {
                    setLoginDialogOpen(false);
                    setAddAccountTarget(null);
                }}
                reason={addAccountTarget ? 'add-account' : undefined}
                initialLogin={addAccountTarget ? '' : selectedAccountForLogin?.login.toString()}
                initialServer={
                    addAccountTarget
                        ? (addAccountTarget.brokerId || addAccountTarget.serverName)
                        : (selectedAccountForLogin?.brokerId || selectedAccountForLogin?.server)
                }
                lockedBrokerId={addAccountTarget && isDesktopBackendTarget() && addAccountTarget.brokerId ? addAccountTarget.brokerId : undefined}
                lockedBrokerDisplayName={addAccountTarget && isDesktopBackendTarget() && addAccountTarget.brokerId ? addAccountTarget.displayLabel : undefined}
            />
            </RetainedLazyFeature>

            <ChangePasswordDialog
                isOpen={changePasswordDialogOpen}
                onClose={() => setChangePasswordDialogOpen(false)}
                accountLogin={selectedAccountForPassword?.login.toString()}
            />

            {accountRemovalOutcome === 'error' && <p role="alert">{tr('Unable to remove the saved account. Try again.')}</p>}
            {accountRemovalOutcome === 'bookmark-only' && (
                <p role="status">{tr('Bookmark removed. Any saved password was left in place because its broker could not be verified.')}</p>
            )}
            <AccountDeleteConfirmPopover
                accountLogin={activeAccountPendingDelete ? activeAccountPendingDelete.login : null}
                onCancel={() => setAccountPendingDelete(null)}
                onConfirm={async () => {
                    if (!activeAccountPendingDelete) return;
                    const target = activeAccountPendingDelete;
                    if (switchRequest.current?.accountKey === accountKey(target)) switchRequest.current.controller.abort();
                    setAccountPendingDelete(null);
                    setAccountRemovalOutcome(null);
                    try {
                        const outcome = await removeSavedAccount(target.login, target.server, target);
                        if (outcome === 'bookmark-only') setAccountRemovalOutcome(outcome);
                        const current = useAppStore.getState();
                        if (outcome === 'removed' && current.isAuthenticated && current.accountId === String(target.login)
                            && isSavedAccountInBrokerSession(target, getCommittedBrokerAccountSessionScope(), getSavedAccountServerIdentities())) {
                            api.auth.logout();
                        }
                    } catch {
                        setAccountRemovalOutcome('error');
                    }
                }}
            />

            <StrategyPropertiesDialog
                isOpen={Boolean(strategyPropsModal)}
                manifest={strategyPropsModal?.manifest ?? null}
                scriptName={
                    strategyPropsModal?.kind === 'edit-local-bot'
                        ? (strategyPropsModal.bot.manifestTitle || strategyPropsModal.bot.name)
                        : strategyPropsModal?.script.name
                }
                symbol={strategyPropsModal?.symbol ?? 'EURUSD'}
                timeframe={strategyPropsModal?.timeframe ?? 'M1'}
                mode={strategyPropsModal?.kind === 'edit-local-bot' ? 'edit' : 'attach'}
                executionTarget={strategyPropsModal?.kind === 'attach-bot' ? strategyPropsModal.executionTarget : 'local'}
                showExecutionTargetSelector={strategyPropsModal?.kind === 'attach-bot'}
                initialValues={strategyPropsModal?.initialValues}
                initialAllowLiveTrading={
                    strategyPropsModal?.kind === 'attach-indicator'
                        ? true
                        : (strategyPropsModal?.initialAllowLiveTrading ?? true)
                }
                initialVisible={strategyPropsModal?.initialVisible ?? true}
                initialAllowedTimeframes={
                    strategyPropsModal?.kind === 'attach-indicator'
                        ? undefined
                        : strategyPropsModal?.initialAllowedTimeframes
                }
                openPositionsCount={
                    strategyPropsModal?.kind === 'attach-indicator'
                        ? 0
                        : (strategyPropsModal?.openPositionsCount ?? 0)
                }
                availableSymbols={strategyPropsModal?.availableSymbols}
                unsafeChangeWarning={strategyPropsWarning}
                isSubmitting={strategyPropsSubmitting}
                onConfirm={handleConfirmStrategyProperties}
                onClose={() => {
                    setStrategyPropsModal(null);
                    setStrategyPropsWarning(null);
                    setStrategyPropsConfirmedSignature(null);
                }}
            />

            <IndicatorPropertiesModalHost
                modalState={indicatorPropsEditor.modalState}
                onApply={indicatorPropsEditor.applyProperties}
                onClose={indicatorPropsEditor.closeProperties}
            />
        </div>
    );
};

function BrokerServerIcon({
    serverName,
    logoInfo,
    muted = false,
}: {
    serverName: string;
    logoInfo?: BrokerLogoInfo;
    muted?: boolean;
}) {
    const candidates = logoInfo?.candidates || [];

    const candidateSignature = JSON.stringify([serverName, candidates]);
    const [attempt, setAttempt] = useState({ signature: candidateSignature, index: 0 });
    // Derive resets during render so a pending effect cannot overwrite a fast image failure.
    const candidateIndex = attempt.signature === candidateSignature ? attempt.index : 0;

    const currentSrc = candidates[candidateIndex];

    if (currentSrc) {
        return (
            <img
                key={currentSrc}
                src={currentSrc}
                alt={`${logoInfo?.brokerName || serverName} Logo`}
                className={`inline-block h-[14px] w-[14px] flex-shrink-0 rounded-sm object-contain ${muted ? 'opacity-70' : ''}`}
                onError={() => setAttempt({ signature: candidateSignature, index: candidateIndex + 1 })}
            />
        );
    }

    return <Icon name="server" size="sm" className="text-zinc-400" />;
}

/** MT5-style account icon - person silhouette with color */
function AccountIcon({ isActive, accountType }: { isActive: boolean; accountType?: TradingAccountType }) {
    const tr = useUiTranslation();
    const label = accountType === 'demo' ? tr('Demo account') : accountType === 'real' ? tr('Real account')
        : accountType === 'contest' ? tr('Contest account') : tr('Account type unavailable');
    return (
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" role="img" aria-label={label}
            data-account-type={accountType || 'unknown'} data-active={isActive}
            className="navigator-account-icon inline-block flex-shrink-0">
            <title>{label}</title>
            <circle cx="8" cy="5" r="3" fill="currentColor" stroke="none" />
            <path d="M2 14c0-3 2.5-5 6-5s6 2 6 5" fill="currentColor" stroke="none" />
        </svg>
    );
}

function TreeItem({
    label,
    icon,
    badge,
    children,
    defaultOpen = false,
    isLast = false,
    onItemClick,
    onItemDoubleClick,
    onContextMenu,
    isFavorite = false,
    accountActive,
    tooltip,
    disabled = false,
    hint,
}: {
    label: string;
    icon: React.ReactNode;
    badge?: React.ReactNode;
    children?: React.ReactNode;
    defaultOpen?: boolean;
    isLast?: boolean;
    onItemClick?: () => void;
    onItemDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
    onContextMenu?: React.MouseEventHandler<HTMLDivElement>;
    isFavorite?: boolean;
    accountActive?: boolean;
    accountType?: TradingAccountType;
    tooltip?: string;
    disabled?: boolean;
    /** Muted secondary text after the label (for example "other server"). */
    hint?: string;
}) {
    const tr = useUiTranslation();
    const hasChildren = React.Children.count(children) > 0;
    const sectionKey = hasChildren ? label : null;
    const [isOpen, setIsOpen] = useState(() => {
        if (!sectionKey) return defaultOpen;
        const stored = readSessionJson<Record<string, boolean>>(SESSION_VIEW_KEYS.navigatorSections, {});
        return typeof stored[sectionKey] === 'boolean' ? stored[sectionKey] : defaultOpen;
    });
    const setSectionOpen = useCallback((next: boolean) => {
        setIsOpen(next);
        if (!sectionKey) return;
        const stored = readSessionJson<Record<string, boolean>>(SESSION_VIEW_KEYS.navigatorSections, {});
        writeSessionJson(SESSION_VIEW_KEYS.navigatorSections, { ...stored, [sectionKey]: next });
    }, [sectionKey]);
    useEffect(() => subscribeWorkspaceViewReset(() => {
        setIsOpen(defaultOpen);
    }), [defaultOpen]);
    const isExpandable = hasChildren && !disabled;
    const isInactiveAccount = accountActive === false;

    return (
        <div className="navigator-tree-item relative min-w-0" style={{ paddingLeft: 12 }}>
            {/* Vertical solid line connecting siblings - hidden for last item */}
            {!isLast && (
                <div
                    className="navigator-tree-item__line absolute top-0 left-[5px] w-px"
                    style={{
                        borderLeft: '1px solid var(--navigator-tree-line, #555)',
                        height: '100%',
                    }}
                />
            )}
            {/* Short vertical line for last item (only to the branch point) */}
            {isLast && (
                <div
                    className="navigator-tree-item__line absolute top-0 left-[5px] w-px"
                    style={{
                        borderLeft: '1px solid var(--navigator-tree-line, #555)',
                        height: '15px',
                    }}
                />
            )}

            {/* Horizontal connector line */}
            <div
                className={`navigator-tree-item__line navigator-tree-item__line--horizontal${!isExpandable ? ' navigator-tree-item__line--leaf' : ''} pointer-events-none absolute left-[5px] z-[1]`}
                style={{
                    top: '15px',
                    width: isExpandable ? '8px' : '26px',
                    borderTop: '1px solid var(--navigator-tree-line, #555)',
                }}
            />

            <div
                className={`navigator-tree-item__row flex min-h-[30px] min-w-0 overflow-hidden items-center gap-1.5 px-1 rounded-sm select-none ${disabled
                    ? 'navigator-tree-item__row--disabled cursor-not-allowed text-zinc-600'
                    : isInactiveAccount
                        ? 'navigator-tree-item__row--inactive group cursor-pointer hover:bg-[#222226]'
                        : 'group cursor-pointer hover:bg-[#222226]'
                    }`}
                data-account-active={accountActive === undefined ? undefined : String(accountActive)}
                aria-disabled={disabled || undefined}
                onContextMenu={disabled ? undefined : onContextMenu}
                aria-label={disabled ? tr("{{value0}}, currently unavailable", { value0: label }) : undefined}
                title={disabled ? tr("{{value0}} is currently unavailable", { value0: label }) : (tooltip ?? (hint ? `${label} (${hint})` : label))}
                onClick={disabled ? undefined : () => {
                    if (hasChildren) {
                        setSectionOpen(!isOpen);
                    } else if (onItemClick) {
                        onItemClick();
                    }
                }}
                onDoubleClick={disabled ? undefined : (event) => {
                    if (onItemDoubleClick) {
                        if (hasChildren) {
                            setSectionOpen(true);
                        }
                        onItemDoubleClick(event);
                    } else if (hasChildren) {
                        setSectionOpen(!isOpen);
                    } else if (onItemClick) {
                        onItemClick();
                    }
                }}
            >
                {isExpandable && (
                    <span className="navigator-tree-item__chevron text-zinc-400 group-hover:text-zinc-100 flex-shrink-0" style={{ marginLeft: -2 }}>
                        {isOpen ? <Icon name="chevron-down" size="xs" /> : <Icon name="chevron-right" size="xs" />}
                    </span>
                )}
                {!isExpandable && <span className="navigator-tree-item__leaf-spacer w-3 flex-shrink-0" />}
                <span className={`navigator-tree-item__icon flex-shrink-0 ${disabled ? 'text-zinc-600' : isInactiveAccount ? 'text-zinc-500 group-hover:text-zinc-400' : 'text-zinc-300 group-hover:text-zinc-100'}`}>{icon}</span>
                <span
                    className={`navigator-tree-item__label flex-1 min-w-0 truncate text-[14px] font-normal ${disabled
                        ? 'text-zinc-500'
                        : isInactiveAccount
                            ? 'navigator-tree-item__label--inactive text-zinc-500 group-hover:text-zinc-400'
                            : 'text-zinc-100 group-hover:text-white'
                        }`}
                    data-account-active={accountActive === undefined ? undefined : String(accountActive)}
                >
                    {label}
                </span>
                {hint && (
                    <span className="navigator-tree-item__hint ml-1.5 min-w-0 truncate text-[11px] text-zinc-500 flex-shrink">{hint}</span>
                )}
                {badge && !disabled && (
                    <span className="ml-auto mr-1 flex-shrink-0">{badge}</span>
                )}
                {isFavorite && (
                    <span className="ml-auto mr-1 flex items-center gap-1 flex-shrink-0">
                        <span title={tr('Favorite account')} aria-label={tr('Favorite account')}>
                            <Icon name="star" size="xs" className="text-amber-400" />
                        </span>
                    </span>
                )}
                {disabled && (
                    <span className="navigator-tree-item__lock ml-auto mr-1 flex-shrink-0 text-zinc-500" aria-hidden="true">
                        <Icon name="lock" size="xs" />
                    </span>
                )}
            </div>
            {!disabled && isOpen && children && (
                <div className="relative">
                    {children}
                </div>
            )}
        </div>
    );
}
