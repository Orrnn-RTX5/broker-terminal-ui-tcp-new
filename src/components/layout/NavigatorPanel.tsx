import { brokerDisplayName, isBrokerName } from '../../services/brokerDisplayName';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import { useBrokerAccountSessionScope } from '../../hooks/useBrokerAccountSessionScope';
import { Icon } from '../ui/Icon';
import React, { lazy, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useAppStore, type SavedAccount } from '../../store/useAppStore';
import { Activity, ArrowDownToLine, ArrowUpFromLine, Bot, Code2, FileCode, FileCode2 } from 'lucide-react';
import { openBottomDockTab, type BottomDockNavigationTab } from '../../services/bottomDockNavigation';
import { useDockLayoutStore } from '../../store/useDockLayoutStore';
import { onWorkspaceSyncEvent } from '../../services/binaryTcpMarketStream';
import { DEFAULT_ORRNN_TEMPLATES } from '../../features/orrnn-editor/OrrnnEditorPanel';
import { OrrnnWorkspaceSyncService } from '../../features/orrnn-editor/orrnnCompilerService';
import type { UserScriptRecord } from '../../features/orrnn-editor/orrnnTypes';
import { liveBotsService, parseWorkspaceSyncPayload, type AlgoBotInstance } from '../../features/live-bots/liveBotsService';
import { ContextMenu, type ContextMenuItemConfig } from '../ui/ContextMenu';
import { RetainedLazyFeature } from '../../startup/RetainedLazyFeature';
import { openAccountFeature } from '../../startup/terminalFeatures';
import { ChangePasswordDialog } from '../ChangePasswordDialog';
import { api } from '../../services/api';
import { getStoredBrokerServer } from '../../services/brokerServers';
import { useSavedAccountServerMigration } from '../../services/savedAccountServerMigration';
import { useKnownBrokerServerName } from '../../services/brokerServerIdentity';
import * as tradeApiModule from '../../api/trade';
import { brokerV2Api } from '../../api/trade';
import { getToken, parseTokenExpiresAt, setRefreshToken, setToken } from '../../api/client';
import { normalizeBrokerServerUrl, toLocalDevProxyUrl } from '../../config/api';
import { getBackendTarget, getRuntimeDiscoveryBaseUrl, isDesktopBackendTarget, resolveBrokerExtApiUrl } from '../../config/backendTarget.js';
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
import type { BrokerDiscoveryItem } from '../../services/brokerDiscovery';
import { getSavedAccountServerIdentities, isSavedAccountInBrokerSession, normalizeSavedAccountServer } from '../../services/savedAccountScope';
import { getCommittedBrokerAccountSessionScope } from '../../services/brokerSession';
import { getCachedAccountSession, rememberAccountSession } from '../../services/accountSessionCache';
import { loadSavedLogin, supportsSavedLogins } from '../../services/savedLogins';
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

    // Keep every saved account for future login; scope only the authenticated
    // tree and Favorites. Logged-out Favorites remain quick-login shortcuts.
    const visibleSavedAccounts = isAuthenticated ? savedAccounts.filter(account => (
        isSavedAccountInBrokerSession(account, brokerScope, accountServerIdentities)
    )) : [];
    const visibleAccounts = [...visibleSavedAccounts];
    // A validated session exists independently of its optional saved bookmark.
    // Restored/legacy accounts must not be presented as logged out. Never use
    // a same-login bookmark from an unproven broker to fill this row's name.
    const activeLogin = Number(accountId);
    if (isAuthenticated && brokerScope.authenticated && brokerScope.accountId === accountId
        && Number.isSafeInteger(activeLogin) && activeLogin > 0
        && !visibleAccounts.some(account => String(account.login) === accountId)) {
        visibleAccounts.push({
            login: activeLogin,
            name: '',
            server: brokerScope.serverUrl || brokerScope.brokerId,
            brokerId: brokerScope.brokerId,
            serverUrl: brokerScope.serverUrl,
        });
    }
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
    const [switchingLogin, setSwitchingLogin] = useState<number | null>(null);
    const [brokerLogoState, setBrokerLogoState] = useState<{ scope: string; logos: Record<string, BrokerLogoInfo> }>({ scope: '', logos: {} });
    const [workspaceScripts, setWorkspaceScripts] = useState<Array<{ scriptId: string; name: string; source: string; synced: boolean }>>(() =>
        DEFAULT_ORRNN_TEMPLATES.map((tpl) => ({
            scriptId: tpl.id,
            name: tpl.name,
            source: tpl.source,
            synced: false,
        })),
    );
    const [liveAlgoBots, setLiveAlgoBots] = useState<AlgoBotInstance[]>([]);

    const menuScopeKey = `${sessionScope}:${isAuthenticated}:${accountId}`;
    const activeBrokerActionMenu = brokerActionMenu?.scopeKey === menuScopeKey ? brokerActionMenu : null;

    useEffect(() => {
        localStorage.removeItem('rtx_saved_password');
        localStorage.removeItem('mt5_credentials');
        localStorage.removeItem('mt5_auto_login');
    }, []);

    useEffect(() => {
        if (!isAuthenticated || !accountId || !brokerScope.authenticated) return;
        const storeState = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
        const activeToken = storeState?.authToken || getStoredNavigatorValue('auth_token');
        if (!activeToken) return;
        rememberAccountSession({
            brokerId: brokerScope.brokerId,
            serverUrl: brokerScope.serverUrl,
            login: accountId,
            authToken: activeToken,
            refreshToken: storeState?.refreshToken || getStoredNavigatorValue('refresh_token') || undefined,
            expiresAt: storeState?.tokenExpiresAt ?? undefined,
        });
    }, [isAuthenticated, accountId, brokerScope]);

    useEffect(() => {
        const defaults = DEFAULT_ORRNN_TEMPLATES.map((tpl) => ({
            scriptId: tpl.id,
            name: tpl.name,
            source: tpl.source,
            synced: false,
        }));
        if (!isAuthenticated || !brokerScope.authenticated || !brokerScope.brokerId) {
            setWorkspaceScripts(defaults);
            setLiveAlgoBots([]);
            return;
        }

        let cancelled = false;
        const parsedLogin = Number(accountId || brokerScope.accountId || 0);
        const numericLogin = Number.isFinite(parsedLogin) ? parsedLogin : 0;
        const syncClient = new OrrnnWorkspaceSyncService({
            brokerId: brokerScope.brokerId,
            accountLogin: numericLogin,
        });

        const mergeRemoteScripts = (records: UserScriptRecord[]) => {
            const byId = new Map<string, { scriptId: string; name: string; source: string; synced: boolean }>();
            for (const item of defaults) byId.set(item.scriptId, item);
            for (const rec of records) {
                if (!rec.deleted_at) {
                    byId.set(rec.script_id, {
                        scriptId: rec.script_id,
                        name: rec.name,
                        source: rec.source_orrnn,
                        synced: true,
                    });
                }
            }
            setWorkspaceScripts(Array.from(byId.values()));
        };

        void syncClient.getSnapshot().then((snap) => {
            if (!cancelled) mergeRemoteScripts(snap.scripts ?? []);
        }).catch(() => undefined);

        const unsubScripts = syncClient.subscribe((delta) => {
            if (cancelled || delta.entity_type !== 'script') return;
            setWorkspaceScripts((prev) => {
                if (delta.op === 'delete') {
                    return prev.filter((item) => item.scriptId !== delta.entity_id);
                }
                const payload = delta.payload_json as unknown as UserScriptRecord | undefined;
                if (!payload?.script_id) return prev;
                const next = prev.filter((item) => item.scriptId !== payload.script_id);
                next.push({
                    scriptId: payload.script_id,
                    name: payload.name,
                    source: payload.source_orrnn,
                    synced: true,
                });
                return next;
            });
        });

        const refreshBots = () => {
            if (!brokerScope.brokerId || numericLogin <= 0) return;
            void liveBotsService.getSnapshot().then((res) => {
                if (!cancelled) setLiveAlgoBots(res.bots ?? []);
            }).catch(() => undefined);
        };
        refreshBots();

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
            unsubScripts();
            unsubWireBots();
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

    // Switch account: seamlessly switch via cached session token or saved password when authenticated,
    // falling back to interactive login only if no session or saved credential exists.
    const handleSwitchAccount = useCallback(async (acc: SavedAccount) => {
        if (isAccountActive(acc) || switchingLogin === acc.login) return;

        localStorage.setItem('rtx_saved_username', String(acc.login));
        localStorage.setItem('rtx_last_login', String(acc.login));
        localStorage.removeItem('rtx_saved_password');

        if (typeof useAppStore.getState === 'function') {
            const currentStoreState = useAppStore.getState();
            const currentActiveToken = currentStoreState?.authToken || getToken();
            if (isAuthenticated && accountId && currentActiveToken) {
                rememberAccountSession({
                    brokerId: brokerScope.brokerId || getStoredNavigatorValue('broker_id') || getStoredNavigatorValue('rtx_broker_id') || acc.brokerId || acc.server,
                    serverUrl: brokerScope.serverUrl || getStoredNavigatorValue('server_url') || getStoredNavigatorValue('backend_url') || acc.serverUrl,
                    login: accountId,
                    authToken: currentActiveToken,
                    refreshToken: currentStoreState?.refreshToken || getStoredNavigatorValue('refresh_token') || undefined,
                    expiresAt: currentStoreState?.tokenExpiresAt || undefined,
                });
            }
            const targetBrokerId = acc.brokerId || brokerScope.brokerId || getStoredNavigatorValue('broker_id') || getStoredNavigatorValue('rtx_broker_id') || acc.server;
            const targetServerUrl = acc.serverUrl || brokerScope.serverUrl || getStoredNavigatorValue('server_url') || getStoredNavigatorValue('backend_url');

            const applyCachedTokenSession = (sessionToApply: NonNullable<ReturnType<typeof getCachedAccountSession>>) => {
                if (!sessionToApply.authToken) return false;
                if (sessionToApply.refreshToken) {
                    setRefreshToken(sessionToApply.refreshToken);
                    sessionStorage.removeItem('refresh_token');
                } else {
                    localStorage.removeItem('refresh_token');
                    sessionStorage.removeItem('refresh_token');
                }
                if (sessionToApply.expiresAt) {
                    localStorage.setItem('token_expires_at', String(sessionToApply.expiresAt));
                    sessionStorage.removeItem('token_expires_at');
                } else {
                    localStorage.removeItem('token_expires_at');
                    sessionStorage.removeItem('token_expires_at');
                }
                setToken(sessionToApply.authToken);
                const store = useAppStore.getState();
                store.setAuthenticated?.(
                    true,
                    String(acc.login),
                    sessionToApply.authToken,
                    sessionToApply.refreshToken,
                    sessionToApply.expiresAt,
                    { ...acc, lastUsed: Date.now() },
                );
                const updatedStore = useAppStore.getState();
                if (updatedStore?.authToken !== sessionToApply.authToken) {
                    store.setAuthTokens?.(sessionToApply.authToken, sessionToApply.refreshToken, sessionToApply.expiresAt);
                }
                if (updatedStore?.accountId !== String(acc.login)) {
                    store.setActiveAccount?.(acc.login);
                }
                return true;
            };

            const cachedSession = getCachedAccountSession({
                brokerId: targetBrokerId,
                serverUrl: targetServerUrl,
                login: acc.login,
            }) || ((brokerScope.brokerId && brokerScope.brokerId !== targetBrokerId) || (brokerScope.serverUrl && brokerScope.serverUrl !== targetServerUrl)
                ? getCachedAccountSession({
                    brokerId: brokerScope.brokerId || targetBrokerId,
                    serverUrl: brokerScope.serverUrl || targetServerUrl,
                    login: acc.login,
                })
                : null);
            const hasVerifiedUnexpiredToken = Boolean(
                cachedSession?.authToken
                && (!cachedSession.expiresAt || cachedSession.expiresAt > Date.now()),
            );
            if (cachedSession && hasVerifiedUnexpiredToken && applyCachedTokenSession(cachedSession)) {
                return;
            }

            if (targetBrokerId && targetServerUrl && (cachedSession?.password || supportsSavedLogins())) {
                try {
                    setSwitchingLogin(acc.login);
                    let passwordToUse = cachedSession?.password || '';
                    if (!passwordToUse && supportsSavedLogins()) {
                        const candidateUrls = Array.from(new Set([
                            targetServerUrl,
                            brokerScope.serverUrl,
                            getStoredNavigatorValue('market_api_url'),
                            getStoredNavigatorValue('server_url'),
                            getStoredNavigatorValue('backend_url'),
                            resolveBrokerExtApiUrl({
                                broker_id: targetBrokerId,
                                server_url: targetServerUrl,
                                backend_url: getStoredNavigatorValue('backend_url') || targetServerUrl,
                                market_api_url: getStoredNavigatorValue('market_api_url') || targetServerUrl,
                            }),
                        ].filter(Boolean)));
                        const savedCredResults = await Promise.all(
                            candidateUrls.map((url) =>
                                loadSavedLogin({ brokerId: targetBrokerId, serverUrl: url }, String(acc.login)).catch(() => null),
                            ),
                        );
                        passwordToUse = savedCredResults.find((cred) => Boolean(cred?.password))?.password || '';
                    }
                    const loginFn = 'authV2Api' in tradeApiModule ? tradeApiModule.authV2Api?.login : undefined;
                    if (passwordToUse && loginFn) {
                        const extApiUrl = resolveBrokerExtApiUrl({
                            broker_id: targetBrokerId,
                            server_url: targetServerUrl,
                            backend_url: getStoredNavigatorValue('backend_url') || targetServerUrl,
                            market_api_url: getStoredNavigatorValue('market_api_url') || targetServerUrl,
                        }) || targetServerUrl;
                        const cleanUrl = toLocalDevProxyUrl(normalizeBrokerServerUrl(extApiUrl).replace(/\/$/, ''));
                        const data = await loginFn({
                            username: String(acc.login),
                            password: passwordToUse,
                            broker_id: targetBrokerId,
                        }, {
                            baseUrl: `${cleanUrl}/api/v2`,
                            skipDynamicUrl: true,
                            persistSession: false,
                        });
                        const token = data?.access_token || data?.token;
                        if (token) {
                            const expiresInSec = Number((data as { expires_in?: unknown }).expires_in);
                            const expiresAt = parseTokenExpiresAt(data.expires_at)
                                ?? (Number.isFinite(expiresInSec) && expiresInSec > 0 ? Date.now() + expiresInSec * 1000 : undefined);
                            const tradingAccountType = resolveTradingAccountType(data) ?? acc.accountType;
                            rememberAccountSession({
                                brokerId: targetBrokerId,
                                serverUrl: targetServerUrl,
                                login: acc.login,
                                authToken: token,
                                refreshToken: data.refresh_token,
                                expiresAt,
                                password: passwordToUse,
                            });
                            if (data.refresh_token) {
                                setRefreshToken(data.refresh_token);
                                sessionStorage.removeItem('refresh_token');
                            } else {
                                localStorage.removeItem('refresh_token');
                                sessionStorage.removeItem('refresh_token');
                            }
                            if (expiresAt) {
                                localStorage.setItem('token_expires_at', String(expiresAt));
                                sessionStorage.removeItem('token_expires_at');
                            } else {
                                localStorage.removeItem('token_expires_at');
                                sessionStorage.removeItem('token_expires_at');
                            }
                            setToken(token);
                            const store = useAppStore.getState();
                            store.setAuthenticated?.(
                                true,
                                String(acc.login),
                                token,
                                data.refresh_token,
                                expiresAt,
                                {
                                    ...acc,
                                    ...(tradingAccountType ? { accountType: tradingAccountType, isLive: tradingAccountType === 'real' } : {}),
                                    lastUsed: Date.now(),
                                },
                            );
                            const updatedStore = useAppStore.getState();
                            if (updatedStore?.authToken !== token) {
                                store.setAuthTokens?.(token, data.refresh_token, expiresAt);
                            }
                            if (updatedStore?.accountId !== String(acc.login)) {
                                store.setActiveAccount?.(acc.login);
                            }
                            return;
                        }
                    }
                } catch {
                    // Fall through to cached token or interactive login dialog if silent login fails
                } finally {
                    setSwitchingLogin(null);
                }
            }

            if (cachedSession?.authToken && applyCachedTokenSession(cachedSession)) {
                return;
            }
        }

        addSavedAccount({ ...acc, lastUsed: Date.now() });
        handleLoginToAccount(acc);
    }, [isAccountActive, switchingLogin, isAuthenticated, accountId, brokerScope, addSavedAccount]);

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
                if (confirm(`Remove account ${acc.login} from saved list?`)) {
                    removeSavedAccount(acc.login, acc.server, acc);
                    // If deleting the currently active/authenticated account,
                    // log out so charts stop and show the placeholder
                    if (isAccountActive(acc)) {
                        api.auth.logout();
                    }
                }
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
        <div className="navigator-panel flex flex-col h-full bg-[#131316] text-zinc-100 select-none border-r border-zinc-700">
            <div className="navigator-panel__body flex-1 overflow-y-auto p-1 scrollbar-thin scrollbar-thumb-zinc-700">
                {/* Accounts */}
                <ContextMenu key={`${sessionScope}:${isAuthenticated}:${accountId}`} items={getGeneralAccountContextMenuItems()} variant="theme">
                    <TreeItem label={tr("Accounts")} icon={<Icon name="user" size="sm" />} defaultOpen>
                        {serverGroups.map(({ serverName, displayLabel, brokerId, serverUrl, logoInfo, accounts: accountsInServer }, sIdx) => {
                            const isLastServer = sIdx === serverGroups.length - 1 && visibleAccounts.length > 0;
                            const brokerTarget: BrokerMenuTarget = { serverName, displayLabel, brokerId, serverUrl };
                            return (
                                <TreeItem
                                    key={displayLabel.toLowerCase() || serverName}
                                    label={displayLabel}
                                    icon={<BrokerServerIcon serverName={serverName} logoInfo={logoInfo} />}
                                    defaultOpen
                                    isLast={isLastServer && visibleAccounts.length > 0}
                                    tooltip={tr("Double-click to add another account")}
                                    onItemDoubleClick={(event) => openBrokerActionMenu(event, brokerTarget)}
                                    onContextMenu={(event) => openBrokerActionMenu(event, brokerTarget)}
                                >
                                    {accountsInServer.map((acc, aIdx) => {
                                        const isActive = isAccountActive(acc);
                                        const isLastAccount = aIdx === accountsInServer.length - 1;
                                        const isSwitching = switchingLogin === acc.login;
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
                                    icon={
                                        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" className="inline-block flex-shrink-0">
                                            <circle cx="8" cy="5" r="3" fill="#71717a" stroke="none" />
                                            <path d="M2 14c0-3 2.5-5 6-5s6 2 6 5" fill="#71717a" stroke="none" />
                                        </svg>
                                    }
                                    isLast
                                    onItemClick={() => handleLoginToAccount()}
                                />
                            </TreeItem>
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
                <TreeItem label={tr("Indicators")} icon={<Icon name="trending-up" size="sm" />} defaultOpen disabled>
                    <TreeItem label={tr("Trend")} icon={<Icon name="folder" size="sm" className="text-amber-300" />}>
                        <TreeItem label={tr("Moving Average")} icon={<Icon name="trending-up" size="sm" />} />
                        <TreeItem label={tr("Bollinger Bands")} icon={<Icon name="trending-up" size="sm" />} isLast />
                    </TreeItem>
                    <TreeItem label={tr("Oscillators")} icon={<Icon name="folder" size="sm" className="text-amber-300" />}>
                        <TreeItem label={tr("RSI")} icon={<Icon name="trending-up" size="sm" />} />
                        <TreeItem label={tr("MACD")} icon={<Icon name="trending-up" size="sm" />} />
                        <TreeItem label={tr("Stochastic")} icon={<Icon name="trending-up" size="sm" />} isLast />
                    </TreeItem>
                    <TreeItem label={tr("Volumes")} icon={<Icon name="folder" size="sm" className="text-amber-300" />} />
                    <TreeItem label={tr("Bill Williams")} icon={<Icon name="folder" size="sm" className="text-amber-300" />} isLast />
                </TreeItem>

                {/* Expert Advisors */}
                <TreeItem label={tr("Automated Strategies")} icon={<Icon name="bot" size="sm" className="text-zinc-400" />} disabled>
                    <TreeItem label={tr("Macd Sample")} icon={<Icon name="bot" size="sm" className="text-zinc-400" />} />
                    <TreeItem label={tr("Moving Average")} icon={<Icon name="bot" size="sm" className="text-zinc-400" />} />
                    <TreeItem label={tr("Examples")} icon={<Icon name="folder" size="sm" className="text-amber-300" />} isLast>
                        <TreeItem label={tr("Momentum")} icon={<Icon name="bot" size="sm" className="text-zinc-400" />} isLast />
                    </TreeItem>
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

                {/* Custom .orrnn Scripts */}
                <TreeItem
                    label="Custom Scripts (.orrnn)"
                    icon={<Code2 size={14} className="text-zinc-300" />}
                    defaultOpen
                >
                    {workspaceScripts.map((script, idx) => (
                        <TreeItem
                            key={script.scriptId}
                            label={`${script.name}.orrnn`}
                            icon={<FileCode2 size={14} className="text-zinc-300" />}
                            isLast={idx === workspaceScripts.length - 1}
                            tooltip={script.synced ? 'Click or double-click to edit or run script' : 'Starter .orrnn template — click to open in Script Editor'}
                            onItemClick={() => {
                                openNavigatorBottomDockTab('Script Editor');
                                window.dispatchEvent(new CustomEvent('rtx:open-orrnn-script', {
                                    detail: {
                                        scriptId: script.scriptId,
                                        name: script.name,
                                        source: script.source,
                                    },
                                }));
                            }}
                            onItemDoubleClick={() => {
                                openNavigatorBottomDockTab('Script Editor');
                                window.dispatchEvent(new CustomEvent('rtx:open-orrnn-script', {
                                    detail: {
                                        scriptId: script.scriptId,
                                        name: script.name,
                                        source: script.source,
                                        applyToChart: true,
                                    },
                                }));
                            }}
                        />
                    ))}
                </TreeItem>

                {/* Live Algo Bots */}
                <TreeItem
                    label="Live Algo Bots"
                    icon={<Bot size={14} className="text-zinc-300" />}
                    defaultOpen
                    isLast
                >
                    {liveAlgoBots.length === 0 ? (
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
                        liveAlgoBots.map((bot, idx) => (
                            <TreeItem
                                key={bot.bot_id}
                                label={`${bot.script_name} (${bot.symbol} · ${bot.status})`}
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
                                isLast={idx === liveAlgoBots.length - 1}
                                tooltip={`${bot.symbol} ${bot.timeframe} · Magic #${bot.magic_number} — click to open Live Bots Monitor`}
                                onItemClick={() => {
                                    openNavigatorBottomDockTab('Live Bots');
                                }}
                            />
                        ))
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
}: {
    label: string;
    icon: React.ReactNode;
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
        <div className="navigator-tree-item relative" style={{ paddingLeft: 12 }}>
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
                className={`navigator-tree-item__row flex min-h-[30px] items-center gap-1.5 px-1 rounded-sm select-none ${disabled
                    ? 'navigator-tree-item__row--disabled cursor-not-allowed text-zinc-600'
                    : isInactiveAccount
                        ? 'navigator-tree-item__row--inactive group cursor-pointer hover:bg-[#222226]'
                        : 'group cursor-pointer hover:bg-[#222226]'
                    }`}
                data-account-active={accountActive === undefined ? undefined : String(accountActive)}
                aria-disabled={disabled || undefined}
                onContextMenu={disabled ? undefined : onContextMenu}
                aria-label={disabled ? tr("{{value0}}, currently unavailable", { value0: label }) : undefined}
                title={disabled ? tr("{{value0}} is currently unavailable", { value0: label }) : tooltip}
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
                {!isExpandable && <span className="w-3 flex-shrink-0" />}
                <span className={`navigator-tree-item__icon flex-shrink-0 ${disabled ? 'text-zinc-600' : isInactiveAccount ? 'text-zinc-500 group-hover:text-zinc-400' : 'text-zinc-300 group-hover:text-zinc-100'}`}>{icon}</span>
                <span
                    className={`navigator-tree-item__label min-w-0 truncate text-[14px] font-normal ${disabled
                        ? 'text-zinc-500'
                        : isInactiveAccount
                            ? 'navigator-tree-item__label--inactive text-zinc-500 group-hover:text-zinc-400'
                            : 'text-zinc-100 group-hover:text-white'
                        }`}
                    data-account-active={accountActive === undefined ? undefined : String(accountActive)}
                >
                    {label}
                </span>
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
