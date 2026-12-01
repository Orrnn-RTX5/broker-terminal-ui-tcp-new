import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useUiTranslation } from '../hooks/useUiTranslation';
import { Icon } from './ui/Icon';
import { isUnavailableDockSection, unavailableDockSections } from '../config/terminalToolAvailability';
import { RetainedLazyFeature } from '../startup/RetainedLazyFeature';
import { useAppStore } from '../store/useAppStore';
import { useToolboxTradeData } from '../hooks/useToolboxTradeData';
import { useLiveBulkCloseCounts } from '../services/livePositionAggregates';
import { loadTerminalHistory, resetTerminalHistorySession } from '../services/terminalHistory';
import { acknowledgeBottomDockTab, getRequestedBottomDockTab } from '../services/bottomDockNavigation';
import {
  readSessionString,
  SESSION_VIEW_KEYS,
  subscribeWorkspaceViewReset,
  writeSessionString,
} from '../services/sessionViewState';
import { onCommittedBrokerAccountSessionScopeChange, getCommittedBrokerAccountSessionScope } from '../services/brokerSession';
import { commandBus } from '../services/commandBus';
import {
  getActiveChartIndicatorBridge,
  subscribeChartIndicatorBridge,
  type ChartIndicatorBridge,
} from '../services/indicatorManager';
import { bindAutomationSessionGuard } from '../store/useSettingsStore';
import { useTesterSessionStore } from '../store/useTesterSessionStore';
import type { OptimizationManifestInput, OptimizationManifestInputEntry } from '../features/strategy-tester/optimization/OptimizationPanel';
import type { TesterScriptManifest } from '../features/strategy-tester/types';
import {
    deriveIndicatorInstanceUuid,
    uint8ToBase64,
    type OrrnnCompilerService,
    type OrrnnWorkspaceSyncService,
} from '../features/orrnn-editor/orrnnCompilerService';
import type { OrrnnIndicatorHost } from '../features/orrnn-editor/orrnnIndicatorHost';
import type { UserScriptRecord } from '../features/orrnn-editor/orrnnTypes';
import type {
  BulkCancelOrdersAction,
  CancelOrderAction,
  CancelOrderWithoutConfirmAction,
  CloseBulkPositionsAction,
  ClosePositionAction,
  ModifyPositionAction,
} from '../contracts/tradeActions';
import { ExposureTab } from '../features/bottom-dock/exposure/ExposureTab';
import { createPreloadableFeature } from '../startup/createPreloadableFeature';
import { runAfterTerminalReady } from '../startup/runAfterTerminalReady';
import { getCurrentBrokerAccountSessionScopeKey } from '../features/bottom-dock/sessionScope';
import { ToolboxTab } from '../features/bottom-dock/toolbox/ToolboxTab';
import { TradeTab } from '../features/bottom-dock/trade/TradeTab';
import { useBottomDockStoreBridge } from '../features/bottom-dock/useBottomDockStoreBridge';
import { useBulkCloseConfirmStore } from '../store/useBulkCloseConfirmStore';
import { useDockLayoutStore } from '../store/useDockLayoutStore';
import { resolveTradeAccountMetrics } from './BottomDock.trade';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../utils/accountCurrency';
import { isReplayTradingEnabled } from '../features/bar-replay/flags';
import { ReplayTradingTab } from '../features/bar-replay/components/ReplayTradingTab';

const findTerminalPanelId = (node: unknown): string | null => {
  if (!node || typeof node !== 'object') return null;
  const record = node as { id?: string; component?: string; children?: unknown[] };
  if (record.component === 'Terminal' && record.id) return record.id;
  if (!Array.isArray(record.children)) return null;
  for (const child of record.children) {
    const nestedId = findTerminalPanelId(child);
    if (nestedId) return nestedId;
  }
  return null;
};

const toggleFloatToolboxDockPanel = (): void => {
  const { layout, floatPanel, redockPanel } = useDockLayoutStore.getState();
  const floatingId = layout.floatingPanels.map((panel) => findTerminalPanelId(panel)).find(Boolean) ?? null;
  if (floatingId) {
    redockPanel(floatingId);
    return;
  }
  const dockedId = findTerminalPanelId(layout.root);
  if (dockedId) floatPanel(dockedId);
};

const CalendarTab = lazy(() => import('./layout/CalendarTab').then(module => ({ default: module.CalendarTab })));
const CompanyTab = lazy(() => import('./layout/CompanyTab').then(module => ({ default: module.CompanyTab })));
const NewsTab = lazy(() => import('./layout/NewsTab').then(module => ({ default: module.NewsTab })));
const journalTabFeature = createPreloadableFeature(() => import('./layout/JournalTab').then(module => ({ default: module.JournalTab })));
const JournalTab = journalTabFeature.Component;
const historyFeature = createPreloadableFeature(() => import('../features/bottom-dock/history/HistoryTab').then(module => ({ default: module.HistoryTab })));

const MemoToolboxTab = memo(ToolboxTab);
const MemoExposureTab = memo(ExposureTab);
const MemoHistoryTab = memo(historyFeature.Component);
const MemoCalendarTab = memo(CalendarTab);
const MemoCompanyTab = memo(CompanyTab);
const MemoNewsTab = memo(NewsTab);
const MemoJournalTab = memo(JournalTab);

const LazyOrrnnEditorPanel = lazy(() => import('../features/orrnn-editor/OrrnnEditorPanel').then(module => ({ default: module.OrrnnEditorPanel })));
const LazyStrategyTesterPanel = lazy(() => import('../features/strategy-tester/components/StrategyTesterPanel').then(module => ({ default: module.StrategyTesterPanel })));
const LazyOptimizationPanel = lazy(() => import('../features/strategy-tester/optimization/OptimizationPanel').then(module => ({ default: module.OptimizationPanel })));
const LazyVisualReplayDockTab = lazy(() => import('../features/strategy-tester/components/VisualReplayDockTab').then(module => ({ default: module.VisualReplayDockTab })));
const LazyLiveBotsPanel = lazy(() => import('../features/live-bots/LiveBotsPanel').then(module => ({ default: module.LiveBotsPanel })));

const HIDDEN_TAB_ROWS: never[] = [];

interface BottomDockProps {
  height?: number | string;
  onHeightChange?: (height: number) => void;
  onClose?: () => void;
  onFloat?: () => void;
  onClosePosition: ClosePositionAction;
  onModifyPosition: ModifyPositionAction;
  onCancelOrder?: CancelOrderAction;
  onCancelBulkOrders?: BulkCancelOrdersAction;
  onCancelOrderWithoutConfirm?: CancelOrderWithoutConfirmAction;
  onCloseBulk?: CloseBulkPositionsAction;
  historyInstrumentCatalog?: readonly unknown[];
}

type TabType =
  | 'Toolbox'
  | 'Trade'
  | 'Exposure'
  | 'History'
  | 'News'
  | 'Mailbox'
  | 'Calendar'
  | 'Company'
  | 'Alerts'
  | 'Journal'
  | 'Script Editor'
  | 'Strategy Tester'
  | 'Visual Replay'
  | 'Live Bots'
  | 'Replay';

interface PendingOrrnnScriptLaunch {
  scriptId: string;
  name: string;
  source: string;
  applyToChart?: boolean;
  nonce: number;
}

const TABS: { id: TabType; locked?: boolean }[] = [
  { id: 'Trade' },
  { id: 'History' },
  { id: 'Exposure', locked: true },
  { id: 'Toolbox' },
  { id: 'News' },
  { id: 'Mailbox', locked: true },
  { id: 'Calendar', locked: true },
  { id: 'Company' },
  { id: 'Alerts', locked: true },
  { id: 'Journal' },
  { id: 'Script Editor' },
  { id: 'Strategy Tester' },
  { id: 'Visual Replay' },
  { id: 'Live Bots' },
];

const getVisibleBottomDockTabs = (): { id: TabType; locked?: boolean }[] => (
  isReplayTradingEnabled() ? [...TABS, { id: 'Replay' }] : TABS
);

const isAvailableTab = (tab: string | null | undefined): tab is TabType => (
  Boolean(tab)
  && getVisibleBottomDockTabs().some((candidate) => candidate.id === tab)
  && (tab === 'Replay' || !isUnavailableDockSection(tab as Exclude<TabType, 'Replay'>))
);

const TAB_HOVER_COMMENTS: Record<TabType, string> = {
  Trade: 'Open positions and live account summary',
  History: 'Closed orders and account history',
  Exposure: 'Asset exposure by currency and symbol',
  Toolbox: 'Terminal toolbox commands and utilities',
  News: 'Market news messages',
  Mailbox: 'Broker mailbox messages',
  Calendar: 'Economic calendar events',
  Company: 'Broker company information',
  Alerts: 'Price and terminal alerts',
  Journal: 'Terminal logs and connection events',
  'Script Editor': 'Orrnn Script Editor (.orrnn compiler and multi-pane indicator host)',
  'Strategy Tester': 'Strategy Tester and Optimization workspace',
  'Visual Replay': 'Visual Strategy Replay controls and playback journal',
  'Live Bots': 'Live Server Algo Bots Monitor (Demo-only and e-Consent guarded)',
  Replay: 'Simulated Bar Replay trading panel',
};

export function BottomDock({
    height,
    onHeightChange,
    onClose,
    onFloat,
    onClosePosition,
    onModifyPosition,
    onCancelOrder,
    onCancelBulkOrders,
    onCancelOrderWithoutConfirm,
    onCloseBulk,
    historyInstrumentCatalog,
}: BottomDockProps) {
    const tr = useUiTranslation();
    // Read trading data directly from store — NOT from props
    // This prevents DockWorkspace.renderPanel from needing to re-create when positions change
    const { account, positions } = useBottomDockStoreBridge();
    const toolboxTrade = useToolboxTradeData();
    const bulkCloseCounts = useLiveBulkCloseCounts(toolboxTrade.positions);

    const [activeTab, setActiveTab] = useState<TabType>(() => {
        const requested = getRequestedBottomDockTab();
        if (isAvailableTab(requested)) return requested;
        const stored = readSessionString(
            SESSION_VIEW_KEYS.bottomDockTab,
            TABS.map((candidate) => candidate.id),
            'Trade',
        );
        return isAvailableTab(stored) ? stored : 'Trade';
    });
    const [historyMounted, setHistoryMounted] = useState(activeTab === 'History');
    const [pendingEditorScript, setPendingEditorScript] = useState<PendingOrrnnScriptLaunch | null>(null);
    // History stays mounted after the first activation so its loaded rows stay warm.
    const selectTab = useCallback((nextTab: TabType) => {
        setActiveTab(nextTab);
        if (nextTab === 'History') setHistoryMounted(true);
    }, []);
    const historyAccountId = useAppStore(state => state.accountId);
    const isTradeSurfaceLive = activeTab === 'Trade';
    const isExposureSurfaceLive = activeTab === 'Exposure';

    const [isResizing, setIsResizing] = useState(false);

    const handleTradeClosePosition = useCallback((id: number, volume?: number) => {
        onClosePosition(id, volume);
    }, [onClosePosition]);

    const handleTradeCloseBulk = useCallback((type: 'ALL' | 'WINNERS' | 'LOSERS', symbol?: string) => {
        onCloseBulk?.(type, symbol);
    }, [onCloseBulk]);

    // Helpers
    // One money formatter for the balance bar and every P&L/profit cell. The
    // precision is the account currency's canonical scale from the backend.
    const accountCurrencyDigits = resolveAccountCurrencyDigits(toolboxTrade.account ?? account);
    const formatMoney = useCallback((val: number | undefined | null) => (
        formatAccountAmount(val ?? 0, accountCurrencyDigits)
    ), [accountCurrencyDigits]);

    // Persist active tab selection across refreshes (cleared on fresh app launch / Reset Layout)
    useEffect(() => {
        writeSessionString(SESSION_VIEW_KEYS.bottomDockTab, activeTab);
        localStorage.setItem('bottomdock-active-tab', activeTab);
    }, [activeTab]);

    useEffect(() => subscribeWorkspaceViewReset(() => {
        setActiveTab('Trade');
    }), []);

    useEffect(() => {
        return runAfterTerminalReady(() => {
            void historyFeature.preload().catch(() => undefined);
            void journalTabFeature.preload().catch(() => undefined);
        });
    }, []);

    // Read history with the account session so the History click paints from
    // memory instead of waiting to start three requests.
    useEffect(() => {
        let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
        const schedulePrefetch = (immediate: boolean) => {
            if (prefetchTimer !== null) {
                clearTimeout(prefetchTimer);
                prefetchTimer = null;
            }
            const run = () => {
                prefetchTimer = null;
                const login = Number.parseInt(String(useAppStore.getState().accountId ?? ''), 10);
                if (!Number.isFinite(login) || login <= 0) return;
                void loadTerminalHistory(login, getCurrentBrokerAccountSessionScopeKey()).catch(() => undefined);
            };
            if (immediate) {
                run();
            } else {
                prefetchTimer = setTimeout(run, 0);
            }
        };
        schedulePrefetch(activeTab === 'History');
        const unsubscribe = onCommittedBrokerAccountSessionScopeChange(() => {
            resetTerminalHistorySession();
            schedulePrefetch(activeTab === 'History');
        });
        return () => {
            if (prefetchTimer !== null) clearTimeout(prefetchTimer);
            unsubscribe();
        };
    }, [historyAccountId, activeTab]);

    useEffect(() => {
        const pendingTab = getRequestedBottomDockTab();
        // The initial state already applied this request. Acknowledge it without another setState.
        if (pendingTab) acknowledgeBottomDockTab(pendingTab);
        const handleOpenBottomDockTab = (event: Event) => {
            const requestedTab = (event as CustomEvent<{ tab?: TabType }>).detail?.tab;
            if (!isAvailableTab(requestedTab)) return;
            selectTab(requestedTab);
            acknowledgeBottomDockTab(requestedTab);
        };

        window.addEventListener('rtx:open-bottom-dock-tab', handleOpenBottomDockTab);
        return () => window.removeEventListener('rtx:open-bottom-dock-tab', handleOpenBottomDockTab);
    }, [selectTab]);

    useEffect(() => {
        const unsubTester = commandBus.subscribe('TOGGLE_STRATEGY_TESTER', () => {
            setActiveTab('Strategy Tester');
        });
        const handleOpenOrrnnScript = (event: Event) => {
            const detail = (event as CustomEvent<{
                scriptId?: string;
                name?: string;
                source?: string;
                applyToChart?: boolean;
            }>).detail;
            setActiveTab('Script Editor');
            if (detail?.source && detail.scriptId && detail.name) {
                setPendingEditorScript({
                    scriptId: detail.scriptId,
                    name: detail.name,
                    source: detail.source,
                    applyToChart: detail.applyToChart,
                    nonce: Date.now(),
                });
            }
        };
        window.addEventListener('rtx:open-orrnn-script', handleOpenOrrnnScript);
        const unsubAutomationGuard = bindAutomationSessionGuard(
            getCurrentBrokerAccountSessionScopeKey,
            onCommittedBrokerAccountSessionScopeChange,
        );
        return () => {
            unsubTester();
            window.removeEventListener('rtx:open-orrnn-script', handleOpenOrrnnScript);
            unsubAutomationGuard();
        };
    }, []);

    // Auto-switch to Journal if the account equity hits 0 (margin call / account blown)
    const prevEquityRef = useRef<number | null>(null);
    useEffect(() => {
        // MERGE: origin/main's guard is a superset of HEAD's. Routing through
        // resolveTradeAccountMetrics covers HEAD's `hasBackendEquity === false` and
        // non-finite-equity checks, and additionally rejects a stale broker-scoped
        // snapshot, so a blown-account jump can never fire on another session's equity.
        const eq = resolveTradeAccountMetrics(account).equity;
        if (eq === null) return;

        // If equity drops to 0 or below from a previously positive state, switch instantly
        if (eq <= 0 && prevEquityRef.current !== null && prevEquityRef.current > 0) {
            // The Journal transition deliberately mirrors this externally supplied account state.
            setActiveTab('Journal');
        }

        prevEquityRef.current = eq;
    // Account scope/metadata is resolved inside the effect; these fields are its intended trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [account?.equity, account?.hasBackendEquity]);

    const activeBulkCloseType = useBulkCloseConfirmStore((state) => (
        state.isOpen && !state.symbol ? state.type : null
    ));

    // Resize Handler
    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (isResizing && onHeightChange) {
                const newHeight = window.innerHeight - e.clientY;
                onHeightChange(Math.max(150, Math.min(newHeight, 800)));
            }
        };
        const handleMouseUp = () => setIsResizing(false);

        if (isResizing) {
            window.addEventListener('mousemove', handleMouseMove);
            window.addEventListener('mouseup', handleMouseUp);
        }
        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isResizing, onHeightChange]);

    return (
        <div
            className="rtx-bottom-dock flex-1 bg-[#131316] border-t border-zinc-700 flex flex-col relative font-sans text-[12px] shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.2)] select-none min-h-0"
            data-resizing={isResizing || undefined}
            style={{ height: height !== undefined ? (typeof height === 'number' ? `${height}px` : height) : '100%', width: '100%', zIndex: 30 }}
        >
            {/* Resize Handle */}
            {onHeightChange && (
                <div
                    className="h-1 cursor-ns-resize hover:bg-emerald-500/50 transition-colors w-full absolute top-0 left-0 z-50"
                    onMouseDown={() => setIsResizing(true)}
                />
            )}

            {onClose && (
                <div
                    className="rtx-bottom-dock__header dock-panel__header absolute top-0 right-0 z-40 flex h-7 shrink-0 items-center px-1.5"
                    onDoubleClick={(e) => {
                        if ((e.target as HTMLElement).closest('button')) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (onFloat) onFloat();
                        else toggleFloatToolboxDockPanel();
                    }}
                >
                    <button
                        type="button"
                        title={tr("Close")}
                        aria-label={tr("Close Toolbox")}
                        onClick={onClose}
                        className="dock-panel__action dock-panel__action--close flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-zinc-400 transition-colors hover:bg-red-500/80 hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-current"
                    >
                        <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                </div>
            )}

            {/* Content Area */}
            <div
                className="rtx-bottom-dock__content flex-1 overflow-hidden relative bg-[#131316] tabular-nums flex flex-col"
                onDoubleClick={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (!target || target.closest('button, input, select, textarea, a, [role="button"], tbody')) return;
                    if (!target.closest('.rtx-trade-tab > div:first-child, .rtx-history-toolbar, .rtx-toolbox-toolbar, .rtx-journal-toolbar, .rtx-news-toolbar, .rtx-company-toolbar, .history-downloader__header, thead, [data-dock-inner-header="true"]')) return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (onFloat) onFloat();
                    else toggleFloatToolboxDockPanel();
                }}
            >
                <div
                    className="h-full min-h-0"
                    hidden={activeTab !== 'Toolbox'}
                    aria-hidden={activeTab !== 'Toolbox'}
                >
                    <RetainedLazyFeature active={activeTab === 'Toolbox'}><MemoToolboxTab /></RetainedLazyFeature>
                </div>
                <div
                    className="h-full min-h-0"
                    hidden={activeTab !== 'Trade'}
                    aria-hidden={activeTab !== 'Trade'}
                >
                    <TradeTab
                        positions={isTradeSurfaceLive ? toolboxTrade.positions ?? [] : HIDDEN_TAB_ROWS}
                        pendingPositions={isTradeSurfaceLive ? toolboxTrade.pendingPositions ?? [] : HIDDEN_TAB_ROWS}
                        account={isTradeSurfaceLive ? toolboxTrade.account : null}
                        onClosePosition={handleTradeClosePosition}
                        onModifyPosition={onModifyPosition}
                        onCancelOrder={onCancelOrder}
                        onCancelBulkOrders={onCancelBulkOrders}
                        onCancelOrderWithoutConfirm={onCancelOrderWithoutConfirm}
                        onCloseBulk={handleTradeCloseBulk}
                        formatMoney={formatMoney}
                        loading={isTradeSurfaceLive ? toolboxTrade.loading : false}
                        error={isTradeSurfaceLive ? toolboxTrade.error : null}
                    />
                </div>
                <div
                    className="h-full min-h-0"
                    hidden={activeTab !== 'Exposure'}
                    aria-hidden={activeTab !== 'Exposure'}
                >
                    <RetainedLazyFeature active={activeTab === 'Exposure'}>
                        <MemoExposureTab
                            positions={isExposureSurfaceLive ? positions ?? [] : HIDDEN_TAB_ROWS}
                            formatMoney={formatMoney}
                            account={isExposureSurfaceLive ? account : null}
                        />
                    </RetainedLazyFeature>
                </div>
                <div
                    className="h-full min-h-0"
                    hidden={activeTab !== 'History'}
                    aria-hidden={activeTab !== 'History'}
                >
                    {(historyMounted || activeTab === 'History') && (
                        <Suspense fallback={null}>
                        <MemoHistoryTab
                            formatMoney={formatMoney}
                            instrumentCatalog={historyInstrumentCatalog}
                            accountBalance={resolveTradeAccountMetrics(toolboxTrade.account ?? account).balance}
                        />
                        </Suspense>
                    )}
                </div>

                {/* Implemented Tabs from Phase 13 & 14 */}
                <div
                    className="h-full min-h-0"
                    hidden={activeTab !== 'Calendar'}
                    aria-hidden={activeTab !== 'Calendar'}
                >
                    <RetainedLazyFeature active={activeTab === 'Calendar'}><MemoCalendarTab /></RetainedLazyFeature>
                </div>
                <div
                    className="h-full min-h-0"
                    hidden={activeTab !== 'Journal'}
                    aria-hidden={activeTab !== 'Journal'}
                >
                    <RetainedLazyFeature active={activeTab === 'Journal'}><MemoJournalTab /></RetainedLazyFeature>
                </div>

                <div
                    className="h-full min-h-0"
                    hidden={activeTab !== 'News'}
                    aria-hidden={activeTab !== 'News'}
                >
                    <RetainedLazyFeature active={activeTab === 'News'}><MemoNewsTab active={activeTab === 'News'} /></RetainedLazyFeature>
                </div>

                <div
                    className="h-full min-h-0 flex-1 overflow-hidden"
                    hidden={activeTab !== 'Script Editor'}
                    aria-hidden={activeTab !== 'Script Editor'}
                >
                    <RetainedLazyFeature active={activeTab === 'Script Editor'}>
                        <ScriptEditorDockTab
                            pendingLaunch={pendingEditorScript}
                            onBotDeployed={() => setActiveTab('Live Bots')}
                        />
                    </RetainedLazyFeature>
                </div>

                <div
                    className="h-full min-h-0 flex-1 overflow-hidden"
                    hidden={activeTab !== 'Strategy Tester'}
                    aria-hidden={activeTab !== 'Strategy Tester'}
                >
                    <RetainedLazyFeature active={activeTab === 'Strategy Tester'}>
                        <StrategyTesterDockTab onSwitchToVisualReplay={() => setActiveTab('Visual Replay')} />
                    </RetainedLazyFeature>
                </div>

                <div
                    className="h-full min-h-0 flex-1 overflow-hidden"
                    hidden={activeTab !== 'Visual Replay'}
                    aria-hidden={activeTab !== 'Visual Replay'}
                >
                    <RetainedLazyFeature active={activeTab === 'Visual Replay'}>
                        <VisualReplayDockTab onCloseReplay={() => setActiveTab('Strategy Tester')} />
                    </RetainedLazyFeature>
                </div>

                <div
                    className="h-full min-h-0 flex-1 overflow-hidden"
                    hidden={activeTab !== 'Live Bots'}
                    aria-hidden={activeTab !== 'Live Bots'}
                >
                    <RetainedLazyFeature active={activeTab === 'Live Bots'}>
                        <LiveBotsDockTab account={toolboxTrade.account ?? account} />
                    </RetainedLazyFeature>
                </div>

                <div
                    className="h-full min-h-0"
                    hidden={activeTab !== 'Company'}
                    aria-hidden={activeTab !== 'Company'}
                >
                    <RetainedLazyFeature active={activeTab === 'Company'}><MemoCompanyTab active={activeTab === 'Company'} /></RetainedLazyFeature>
                </div>

                {isReplayTradingEnabled() && (
                    <div
                        className="h-full min-h-0"
                        hidden={activeTab !== 'Replay'}
                        aria-hidden={activeTab !== 'Replay'}
                    >
                        <RetainedLazyFeature active={activeTab === 'Replay'}><ReplayTradingTab /></RetainedLazyFeature>
                    </div>
                )}

                {/* Placeholder Tabs */}
                {['Mailbox', 'Alerts'].includes(activeTab) && (
                    <PlaceholderTab title={activeTab} />
                )}
            </div>

            {/* Bottom Tabs */}
            <div
                className="rtx-bottom-dock__tabs relative flex h-[30px] min-h-[30px] max-h-[30px] flex-nowrap items-stretch overflow-x-hidden overflow-y-visible bg-[#080c18] border-t border-zinc-700/80 select-none p-0"
                data-dock-inner-header="true"
            >
                <div className="rtx-bottom-dock__tab-content flex h-full min-w-0 items-stretch overflow-x-hidden overflow-y-visible">
                <div className="rtx-dock-tab-scroller flex h-full min-w-0 flex-nowrap items-stretch overflow-x-auto overflow-y-visible">
                    {getVisibleBottomDockTabs().map((tab) => {
                        const unavailableReason = tab.locked && tab.id !== 'Replay' && isUnavailableDockSection(tab.id)
                            ? unavailableDockSections[tab.id]
                            : undefined;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                data-dock-drag-handle={unavailableReason ? undefined : 'true'}
                                disabled={Boolean(unavailableReason)}
                                aria-disabled={unavailableReason ? true : undefined}
                                title={tr(unavailableReason || TAB_HOVER_COMMENTS[tab.id])}
                                aria-label={unavailableReason ? tr(tab.id) : `${tr(tab.id)} — ${tr(TAB_HOVER_COMMENTS[tab.id])}`}
                                aria-description={tr(unavailableReason || TAB_HOVER_COMMENTS[tab.id])}
                                onMouseEnter={() => {
                                    if (tab.id === 'History') void historyFeature.preload().catch(() => undefined);
                                    else if (tab.id === 'Journal') void journalTabFeature.preload().catch(() => undefined);
                                }}
                                onFocus={() => {
                                    if (tab.id === 'History') void historyFeature.preload().catch(() => undefined);
                                    else if (tab.id === 'Journal') void journalTabFeature.preload().catch(() => undefined);
                                }}
                                onClick={() => {
                                    if (unavailableReason) return;
                                    selectTab(tab.id);
                                }}
                                className={`rtx-dock-tab inline-flex h-full items-center justify-center gap-1 px-4 text-[12px] font-normal leading-none whitespace-nowrap rounded-none border-r border-zinc-800 border-t-0 transition-colors duration-75 relative
                        ${unavailableReason ? 'rtx-dock-tab--locked cursor-not-allowed' : ''}
                        ${activeBulkCloseType === null && activeTab === tab.id
                                    ? 'active-tab'
                                    : ''}`}
                            >
                                {tab.id === 'Replay' ? tr('Replay Trading') : tr(tab.id)}
                                {unavailableReason ? (
                                    <span className="inline-flex shrink-0" aria-hidden="true"><Icon name="lock" size="xs" /></span>
                                ) : null}
                            </button>
                        );
                    })}
                </div>
                <div className="rtx-dock-tab-actions rtx-bulk-close-group flex h-full shrink-0 flex-nowrap items-stretch">
                    <button
                        type="button"
                        title={tr("Close all in-profit positions")}
                        aria-label={tr("Close In-Profit")}
                        aria-pressed={activeBulkCloseType === 'WINNERS'}
                        onClick={() => handleTradeCloseBulk('WINNERS')}
                        disabled={!onCloseBulk || bulkCloseCounts.profitable === 0}
                        className={`rtx-dock-tab rtx-trade-bulk-close rtx-bulk-close rtx-bulk-close--winners inline-flex h-full items-center justify-center px-4 text-[12px] font-normal leading-none whitespace-nowrap rounded-none border-r border-zinc-800 border-t-0 transition-colors duration-75 relative disabled:cursor-not-allowed ${activeBulkCloseType === 'WINNERS' ? 'active-tab' : ''}`}
                    >
                        <span className="rtx-bulk-close__label">{tr("Close In-Profit")}</span>
                    </button>
                    <button
                        type="button"
                        title={tr("Close all in-loss positions")}
                        aria-label={tr("Close In-Loss")}
                        aria-pressed={activeBulkCloseType === 'LOSERS'}
                        onClick={() => handleTradeCloseBulk('LOSERS')}
                        disabled={!onCloseBulk || bulkCloseCounts.losing === 0}
                        className={`rtx-dock-tab rtx-trade-bulk-close rtx-bulk-close rtx-bulk-close--losers inline-flex h-full items-center justify-center px-4 text-[12px] font-normal leading-none whitespace-nowrap rounded-none border-r border-zinc-800 border-t-0 transition-colors duration-75 relative disabled:cursor-not-allowed ${activeBulkCloseType === 'LOSERS' ? 'active-tab' : ''}`}
                    >
                        <span className="rtx-bulk-close__label">{tr("Close In-Loss")}</span>
                    </button>
                    <button
                        type="button"
                        title={tr("Close all open positions")}
                        aria-label={tr("Close All")}
                        aria-pressed={activeBulkCloseType === 'ALL'}
                        onClick={() => handleTradeCloseBulk('ALL')}
                        disabled={!onCloseBulk || bulkCloseCounts.all === 0}
                        className={`rtx-dock-tab rtx-trade-bulk-close rtx-bulk-close rtx-bulk-close--all inline-flex h-full items-center justify-center px-4 text-[12px] font-normal leading-none whitespace-nowrap rounded-none border-r border-zinc-800 border-t-0 transition-colors duration-75 relative disabled:cursor-not-allowed ${activeBulkCloseType === 'ALL' ? 'active-tab' : ''}`}
                    >
                        <span className="rtx-bulk-close__label">{tr("Close All")}</span>
                    </button>
                </div>
                </div>
            </div>
        </div>
    );
}

function PlaceholderTab({ title }: { title: string }) {
    const tr = useUiTranslation();
    return (
        <div
            className="rtx-placeholder-tab flex-1 h-full flex flex-col select-none overflow-hidden"
            style={{
                background: 'var(--bg-secondary, #131316)',
                color: 'var(--text-tertiary, #808088)',
            }}
        >
            <div className="rtx-trade-view-bar" data-dock-inner-header="true">
                <span className="rtx-trade-subtab-btn" aria-selected="true" style={{ cursor: 'default' }}>
                    {tr(title)}
                </span>
            </div>
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center px-4">
                <div
                    className="flex flex-col items-center justify-center rounded-sm px-6 py-4 text-center"
                    style={{
                        background: 'var(--bg-tertiary, #191a1e)',
                        border: '1px solid var(--border-primary, #28282e)',
                    }}
                >
                    <Icon name="briefcase" size="lg" className="mb-2 opacity-40" />
                    <div
                        className="text-[13px] leading-[19.5px] font-normal mb-0.5"
                        style={{ color: 'var(--text-primary, #e2e2e8)' }}
                    >
                        {tr(title)}
                    </div>
                    <div
                        className="text-[12px] leading-[18px] font-normal"
                        style={{ color: 'var(--text-tertiary, #808088)' }}
                    >
                        {tr("No active items to display")}
                    </div>
                </div>
            </div>
        </div>
    );
}

export { ToolboxTab };

const ScriptEditorDockTab = memo(function ScriptEditorDockTab({
    pendingLaunch,
    onBotDeployed,
}: {
    pendingLaunch: PendingOrrnnScriptLaunch | null;
    onBotDeployed?: () => void;
}) {
    const [activeBridge, setActiveBridge] = useState<ChartIndicatorBridge | null>(() => getActiveChartIndicatorBridge());
    const [compilerService, setCompilerService] = useState<OrrnnCompilerService | null>(null);
    const [syncService, setSyncService] = useState<OrrnnWorkspaceSyncService | null>(null);
    const [scopeRev, setScopeRev] = useState(0);
    const hostRef = useRef<OrrnnIndicatorHost | null>(null);

    useEffect(() => {
        setActiveBridge(getActiveChartIndicatorBridge());
        return subscribeChartIndicatorBridge(() => {
            setActiveBridge(getActiveChartIndicatorBridge());
        });
    }, []);

    useEffect(() => onCommittedBrokerAccountSessionScopeChange(() => {
        setScopeRev((prev) => prev + 1);
    }), []);

    useEffect(() => {
        let cancelled = false;
        let localCompiler: OrrnnCompilerService | null = null;
        void import('../features/orrnn-editor/orrnnCompilerService').then(({ OrrnnCompilerService: CompilerCtor }) => {
            if (cancelled) return;
            localCompiler = new CompilerCtor();
            setCompilerService(localCompiler);
        });
        return () => {
            cancelled = true;
            localCompiler?.dispose();
            setCompilerService(null);
        };
    }, []);

    useEffect(() => {
        const scope = getCommittedBrokerAccountSessionScope();
        if (!scope.authenticated || !scope.brokerId) {
            setSyncService(null);
            return undefined;
        }
        let cancelled = false;
        let client: OrrnnWorkspaceSyncService | null = null;
        const parsedLogin = Number(scope.accountId || 0);
        void import('../features/orrnn-editor/orrnnCompilerService').then(({ OrrnnWorkspaceSyncService: SyncCtor }) => {
            if (cancelled) return;
            client = new SyncCtor({
                brokerId: scope.brokerId,
                accountLogin: Number.isFinite(parsedLogin) ? parsedLogin : 0,
            });
            setSyncService(client);
        });
        return () => {
            cancelled = true;
            client?.close();
            setSyncService(null);
        };
    }, [scopeRev]);

    const indicatorHost = activeBridge?.getOrrnnHost() ?? null;
    hostRef.current = indicatorHost;
    const syncServiceRef = useRef<OrrnnWorkspaceSyncService | null>(null);
    syncServiceRef.current = syncService;
    const symbol = activeBridge?.getSymbol() || 'EURUSD';
    const timeframe = activeBridge?.getTimeframe() || 'M1';

    useEffect(() => {
        if (!pendingLaunch?.applyToChart || !pendingLaunch.source || !hostRef.current) return;
        let cancelled = false;
        void import('../features/orrnn-editor/orrnnCompilerCore').then(async ({ compileOrrnnSource }) => {
            if (cancelled || !hostRef.current) return;
            const compiled = compileOrrnnSource(pendingLaunch.source, { scriptId: pendingLaunch.scriptId });
            if (compiled.ok && compiled.rx5Bytes && compiled.manifest) {
                const activeSync = syncServiceRef.current;
                if (activeSync) {
                    const rx5Base64 = uint8ToBase64(compiled.rx5Bytes);
                    await activeSync
                        .upsertScript({
                            script_id: pendingLaunch.scriptId,
                            broker_id: '',
                            account_login: 0,
                            name: pendingLaunch.name,
                            mode: compiled.manifest.mode,
                            source_orrnn: pendingLaunch.source,
                            rx5_sha256: compiled.rx5Sha256 ?? '',
                            rx5_base64: rx5Base64,
                            rx5_bytes_b64: rx5Base64,
                            manifest: compiled.manifest,
                            version: 1,
                        })
                        .catch(() => undefined);
                }
                if (cancelled || !hostRef.current) return;
                void hostRef.current.addOrReplaceIndicator({
                    instanceId: deriveIndicatorInstanceUuid(pendingLaunch.scriptId, symbol),
                    scriptId: pendingLaunch.scriptId,
                    rx5Bytes: compiled.rx5Bytes,
                    symbol,
                    timeframe,
                });
            }
        });
        return () => { cancelled = true; };
    }, [pendingLaunch, symbol, timeframe]);

    const initialScripts = useMemo<UserScriptRecord[] | undefined>(() => {
        if (!pendingLaunch) return undefined;
        const scope = getCommittedBrokerAccountSessionScope();
        const parsedLogin = Number(scope.accountId || 0);
        return [
            {
                script_id: pendingLaunch.scriptId,
                broker_id: scope.brokerId || '',
                account_login: Number.isFinite(parsedLogin) ? parsedLogin : 0,
                name: pendingLaunch.name,
                mode: 'indicator',
                source_orrnn: pendingLaunch.source,
                rx5_sha256: '',
                version: 1,
                updated_at: new Date().toISOString(),
            },
        ];
    }, [pendingLaunch]);

    return (
        <Suspense fallback={null}>
            <LazyOrrnnEditorPanel
                key={pendingLaunch ? `launch-${pendingLaunch.nonce}` : 'default'}
                compilerService={compilerService ?? undefined}
                indicatorHost={indicatorHost}
                syncService={syncService}
                symbol={symbol}
                timeframe={timeframe}
                initialScripts={initialScripts}
                onBotDeployed={() => onBotDeployed?.()}
            />
        </Suspense>
    );
});

const toOptimizationManifest = (manifest: TesterScriptManifest | null): OptimizationManifestInput | null => {
    if (!manifest) return null;
    const toOptType = (type: string): OptimizationManifestInputEntry['type'] => {
        if (type === 'int' || type === 'float' || type === 'bool' || type === 'enum') return type;
        return 'string';
    };
    return {
        scriptName: manifest.title,
        flagGpuCompatible: manifest.gpuCompatible !== false,
        inputs: manifest.inputs.map((entry) => ({
            name: entry.id,
            label: entry.title,
            type: toOptType(entry.type),
            defaultValue: entry.defval,
            step: entry.step,
            min: entry.min,
            max: entry.max,
            options: entry.options,
        })),
    };
};

const StrategyTesterDockTab = memo(function StrategyTesterDockTab({
    onSwitchToVisualReplay,
}: {
    onSwitchToVisualReplay: () => void;
}) {
    const tr = useUiTranslation();
    const manifest = useTesterSessionStore((state) => state.manifest);
    const config = useTesterSessionStore((state) => state.config);
    const optimizationProgress = useTesterSessionStore((state) => state.optimizationProgress);
    const optimizationResults = useTesterSessionStore((state) => state.optimizationResults);
    const optAbortRef = useRef<AbortController | null>(null);
    useEffect(() => () => {
        optAbortRef.current?.abort();
        optAbortRef.current = null;
    }, []);
    const marketWatchSymbols = useMemo(() => {
        const state = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
        const keys = state?.ticks ? Object.keys(state.ticks) : [];
        if (state?.selectedSymbol && !keys.includes(state.selectedSymbol)) {
            keys.unshift(state.selectedSymbol);
        }
        return keys;
    }, []);
    const optimizationManifest = useMemo(() => toOptimizationManifest(manifest), [manifest]);

    return (
        <Suspense fallback={null}>
            <LazyStrategyTesterPanel
                onLoadRx5File={(bytes) => {
                    useTesterSessionStore.getState().importRx5ManifestBytes(bytes);
                }}
                onStartRun={(nextConfig) => {
                    const testerStore = useTesterSessionStore.getState();
                    testerStore.setStatus('running');
                    testerStore.setReplayFrames([]);
                    testerStore.setProgress({
                        completedBars: 0,
                        totalBars: 0,
                        pct: 0,
                        phaseLabel: 'Compiling & loading OBC1 VM…',
                    });
                    testerStore.appendJournal({
                        timeMs: Date.now(),
                        level: 'info',
                        source: 'StrategyTester',
                        message: `Started backtest "${nextConfig.scriptTitle}" on ${nextConfig.symbol} (${nextConfig.timeframe}, ${nextConfig.modelingMode})`,
                    });
                    if (nextConfig.visualMode) {
                        testerStore.setVisualModeActive(true);
                        onSwitchToVisualReplay();
                    }
                    void import('../features/strategy-tester/services/strategyTesterRunner')
                        .then(({ runStrategyBacktest }) =>
                            runStrategyBacktest({
                                config: nextConfig,
                                inputs: useTesterSessionStore.getState().inputs,
                                rx5Bytes: useTesterSessionStore.getState().rx5Bytes,
                                collectReplayFrames: nextConfig.visualMode,
                                onProgress: (info) => {
                                    useTesterSessionStore.getState().setProgress(info);
                                },
                                isCancelled: () => useTesterSessionStore.getState().status === 'cancelled',
                            }),
                        )
                        .then((result) => {
                            const st = useTesterSessionStore.getState();
                            if (st.status === 'cancelled') return;
                            st.updateConfig({
                                scriptTitle: result.scriptTitle,
                                rx5Sha256: result.rx5Sha256,
                            });
                            st.setResults({
                                report: result.report,
                                equityCurve: result.equityCurve,
                                deals: result.deals,
                                orders: result.orders,
                                replayFrames: result.replayFrames,
                            });
                            st.setProgress({
                                completedBars: result.report.barsCount,
                                totalBars: result.report.barsCount,
                                pct: 100,
                                ticksProcessed: result.report.ticksCount,
                                elapsedMs: result.report.elapsedMs,
                                phaseLabel: 'Completed',
                            });
                            st.appendJournal({
                                timeMs: Date.now(),
                                level: 'trade',
                                source: 'StrategyTester',
                                message: `Completed "${result.scriptTitle}": ${result.report.totalTrades} trades, Net Profit ${result.report.totalNetProfit.toFixed(2)} ${result.report.depositCurrency}, PF ${result.report.profitFactor.toFixed(2)} (${result.report.elapsedMs}ms)`,
                            });
                            if (!nextConfig.visualMode) {
                                st.setActiveTab('overview');
                            }
                        })
                        .catch((err) => {
                            const msg = err instanceof Error ? err.message : String(err);
                            const st = useTesterSessionStore.getState();
                            st.setStatus('error', msg);
                            st.appendJournal({
                                timeMs: Date.now(),
                                level: 'error',
                                source: 'StrategyTester',
                                message: `Backtest error: ${msg}`,
                            });
                        });
                }}
                onStopRun={() => {
                    useTesterSessionStore.getState().setStatus('cancelled');
                }}
                optimizationSlot={(
                    <LazyOptimizationPanel
                        manifest={optimizationManifest}
                        dateBounds={{ from: config.dateFrom, to: config.dateTo }}
                        marketWatchSymbols={marketWatchSymbols}
                        progress={optimizationProgress ?? undefined}
                        results={optimizationResults}
                        onStartOptimization={(optConfig) => {
                            if (!optConfig.valid) return;
                            optAbortRef.current?.abort();
                            const abortController = new AbortController();
                            optAbortRef.current = abortController;

                            const testerStore = useTesterSessionStore.getState();
                            testerStore.setOptimizationResults([]);
                            testerStore.setOptimizationProgress({
                                phase: 'running_cpu',
                                completedPasses: 0,
                                totalPasses: Math.max(1, optConfig.totalCombinations),
                                elapsedMs: 0,
                                dedupCacheHits: 0,
                            });
                            testerStore.appendJournal({
                                timeMs: Date.now(),
                                level: 'info',
                                source: 'Optimization',
                                message: `Started ${optConfig.optimizationMode} optimization (${optConfig.computeBackend}, criterion=${optConfig.fitnessCriterion}, forward=${optConfig.forwardSplit}, combos=${optConfig.totalCombinations})`,
                            });

                            void import('../features/strategy-tester/services/optimizationRunner')
                                .then(({ runStrategyOptimization }) => {
                                    const snapshot = useTesterSessionStore.getState();
                                    return runStrategyOptimization({
                                        testerConfig: snapshot.config,
                                        optConfig,
                                        inputs: snapshot.inputs,
                                        rx5Bytes: snapshot.rx5Bytes,
                                        marketWatchSymbols,
                                        signal: abortController.signal,
                                        onProgress: (prog, resultsSnapshot) => {
                                            const st = useTesterSessionStore.getState();
                                            st.setOptimizationProgress(prog);
                                            st.setOptimizationResults(resultsSnapshot);
                                        },
                                    });
                                })
                                .then((optRes) => {
                                    const st = useTesterSessionStore.getState();
                                    st.setOptimizationProgress(optRes.progress);
                                    st.setOptimizationResults(optRes.results);
                                    st.appendJournal({
                                        timeMs: Date.now(),
                                        level: optRes.cancelled ? 'warn' : 'trade',
                                        source: 'Optimization',
                                        message: optRes.cancelled
                                            ? `Cancelled optimization after ${optRes.results.length} passes (${optRes.progress.elapsedMs}ms)`
                                            : `Completed ${optRes.results.length} optimization passes in ${optRes.progress.elapsedMs}ms (dedup hits: ${optRes.progress.dedupCacheHits ?? 0})`,
                                    });
                                })
                                .catch((err) => {
                                    const msg = err instanceof Error ? err.message : String(err);
                                    const st = useTesterSessionStore.getState();
                                    st.setOptimizationProgress({
                                        phase: 'error',
                                        completedPasses: st.optimizationProgress?.completedPasses ?? 0,
                                        totalPasses: st.optimizationProgress?.totalPasses ?? 1,
                                        elapsedMs: st.optimizationProgress?.elapsedMs ?? 0,
                                        errorMessage: msg,
                                    });
                                    st.appendJournal({
                                        timeMs: Date.now(),
                                        level: 'error',
                                        source: 'Optimization',
                                        message: `Optimization error: ${msg}`,
                                    });
                                });
                        }}
                        onCancelOptimization={() => {
                            optAbortRef.current?.abort();
                            useTesterSessionStore.getState().appendJournal({
                                timeMs: Date.now(),
                                level: 'warn',
                                source: 'Optimization',
                                message: 'Optimization cancel requested by user',
                            });
                        }}
                        onApplyPass={(pass) => {
                            const testerStore = useTesterSessionStore.getState();
                            for (const [key, value] of Object.entries(pass.params)) {
                                testerStore.setInputValue(key, value);
                            }
                            testerStore.setActiveTab('inputs');
                        }}
                        tr={tr}
                    />
                )}
            />
        </Suspense>
    );
});

const VisualReplayDockTab = memo(function VisualReplayDockTab({
    onCloseReplay,
}: {
    onCloseReplay: () => void;
}) {
    return (
        <Suspense fallback={null}>
            <LazyVisualReplayDockTab onCloseReplay={onCloseReplay} />
        </Suspense>
    );
});

const LiveBotsDockTab = memo(function LiveBotsDockTab({
    account,
}: {
    account: unknown;
}) {
    const [scopeTick, setScopeTick] = useState(0);
    useEffect(() => onCommittedBrokerAccountSessionScopeChange(() => {
        setScopeTick((prev) => prev + 1);
    }), []);

    const { brokerId, accountLogin, isInvestor } = useMemo(() => {
        void scopeTick;
        const scope = getCommittedBrokerAccountSessionScope();
        const acct = account as {
            login?: number | string;
            brokerId?: string;
            broker?: string;
            isInvestor?: boolean;
        } | null;
        const parsedLogin = Number(scope.accountId || acct?.login || 0);
        return {
            brokerId: scope.brokerId || acct?.brokerId || acct?.broker || '',
            accountLogin: Number.isFinite(parsedLogin) && parsedLogin > 0 ? parsedLogin : null,
            isInvestor: Boolean(acct?.isInvestor),
        };
    }, [account, scopeTick]);

    return (
        <Suspense fallback={null}>
            <LazyLiveBotsPanel
                brokerId={brokerId}
                accountLogin={accountLogin}
                isInvestor={isInvestor}
            />
        </Suspense>
    );
});
