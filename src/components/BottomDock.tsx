import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from 'react';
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
import { onCommittedBrokerAccountSessionScopeChange } from '../services/brokerSession';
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
import { useReplayStore } from '../features/bar-replay/useReplayStore';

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
const AlertsTab = lazy(() => import('../features/bottom-dock/alerts/AlertsTab').then(module => ({ default: module.AlertsTab })));
const mailFeature = createPreloadableFeature(() => import('../features/bottom-dock/mailbox/MailboxTab').then(module => ({ default: module.MailboxTab })));
const journalTabFeature = createPreloadableFeature(() => import('./layout/JournalTab').then(module => ({ default: module.JournalTab })));
const JournalTab = journalTabFeature.Component;
const historyFeature = createPreloadableFeature(() => import('../features/bottom-dock/history/HistoryTab').then(module => ({ default: module.HistoryTab })));

const MemoToolboxTab = memo(ToolboxTab);
const MemoExposureTab = memo(ExposureTab);
const MemoHistoryTab = memo(historyFeature.Component);
const MemoCalendarTab = memo(CalendarTab);
const MemoCompanyTab = memo(CompanyTab);
const MemoNewsTab = memo(NewsTab);
const MemoAlertsTab = memo(AlertsTab);
const MemoMailboxTab = memo(mailFeature.Component);
const MemoJournalTab = memo(JournalTab);

const isMailboxTabEnabled = (): boolean => !isUnavailableDockSection('Mailbox');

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

type TabType = 'Toolbox' | 'Trade' | 'Exposure' | 'History' | 'News' | 'Mailbox' | 'Calendar' | 'Company' | 'Alerts' | 'Journal' | 'Replay';

const TABS: { id: TabType; locked?: boolean }[] = [
  { id: 'Trade' },
  { id: 'History' },
  { id: 'Exposure' },
  { id: 'Toolbox' },
  { id: 'News' },
  { id: 'Mailbox' },
  { id: 'Calendar' },
  { id: 'Company' },
  { id: 'Alerts' },
  { id: 'Journal' },
];

const isReplaySessionActive = (): boolean => {
  const { activePanelId, status } = useReplayStore.getState();
  return Boolean(activePanelId) && status !== 'idle';
};

const isReplayTabVisible = (replayActive: boolean): boolean => (
  isReplayTradingEnabled() && replayActive
);

const getVisibleBottomDockTabs = (replayActive: boolean): { id: TabType; locked?: boolean }[] => (
  isReplayTabVisible(replayActive) ? [...TABS, { id: 'Replay' }] : TABS
);

const isAvailableTab = (tab: string | null | undefined, replayActive = isReplaySessionActive()): tab is TabType => (
  Boolean(tab)
  && getVisibleBottomDockTabs(replayActive).some((candidate) => candidate.id === tab)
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

    const isReplayActive = useReplayStore((state) => Boolean(state.activePanelId) && state.status !== 'idle');
    const showReplayTab = isReplayTabVisible(isReplayActive);

    const [tabState, setTabState] = useState<{
        selected: TabType;
        fallback: Exclude<TabType, 'Replay'>;
    }>(() => {
        const stored = readSessionString(
            SESSION_VIEW_KEYS.bottomDockTab,
            TABS.map((candidate) => candidate.id),
            'Trade',
        );
        const fallback: Exclude<TabType, 'Replay'> = stored !== 'Replay' && isAvailableTab(stored, false)
            ? stored
            : 'Trade';
        const requested = getRequestedBottomDockTab();
        if (isAvailableTab(requested)) {
            return {
                selected: requested,
                fallback: requested !== 'Replay' ? requested : fallback,
            };
        }
        return { selected: fallback, fallback };
    });
    const activeTab: TabType = tabState.selected === 'Replay' && !showReplayTab
        ? tabState.fallback
        : tabState.selected;
    const [historyMounted, setHistoryMounted] = useState(activeTab === 'History');
    // History stays mounted after the first activation so its loaded rows stay warm.
    const selectTab = useCallback((nextTab: TabType) => {
        setTabState((prev) => ({
            selected: nextTab,
            fallback: nextTab !== 'Replay' ? nextTab : prev.fallback,
        }));
        if (nextTab === 'History') setHistoryMounted(true);
    }, []);
    const historyAccountId = useAppStore(state => state.accountId);
    const isTradeSurfaceLive = activeTab === 'Trade';
    const isExposureSurfaceLive = activeTab === 'Exposure';

    const [isResizing, setIsResizing] = useState(false);

    const handleTradeClosePosition = useCallback((id: number, volume?: number) => {
        return onClosePosition(id, volume);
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
        if (activeTab === 'Replay') return;
        writeSessionString(SESSION_VIEW_KEYS.bottomDockTab, activeTab);
        localStorage.setItem('bottomdock-active-tab', activeTab);
    }, [activeTab]);

    useEffect(() => subscribeWorkspaceViewReset(() => {
        setTabState({ selected: 'Trade', fallback: 'Trade' });
    }), []);

    useEffect(() => useReplayStore.subscribe((state, prevState) => {
        const wasActive = Boolean(prevState.activePanelId) && prevState.status !== 'idle';
        const isNowActive = Boolean(state.activePanelId) && state.status !== 'idle';
        if (wasActive && !isNowActive) {
            setTabState((prev) => (
                prev.selected === 'Replay'
                    ? { selected: prev.fallback, fallback: prev.fallback }
                    : prev
            ));
        }
    }), []);

    useEffect(() => {
        return runAfterTerminalReady(() => {
            void historyFeature.preload().catch(() => undefined);
            void journalTabFeature.preload().catch(() => undefined);
        });
    }, []);

    // Auto-switch to Journal if the account equity hits 0 (margin call / account blown)
    const prevEquityRef = useRef<number | null>(null);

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
                const storeState = useAppStore.getState();
                if (!storeState.isAuthenticated) return;
                const login = Number.parseInt(String(storeState.accountId ?? ''), 10);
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
            prevEquityRef.current = null;
            resetTerminalHistorySession();
            // Defer until after emitSessionChange() finishes aborting the prior
            // session's AbortController so the new account's history prefetch
            // is not immediately canceled and cached as empty.
            schedulePrefetch(false);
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
        // MERGE: origin/main's guard is a superset of HEAD's. Routing through
        // resolveTradeAccountMetrics covers HEAD's `hasBackendEquity === false` and
        // non-finite-equity checks, and additionally rejects a stale broker-scoped
        // snapshot, so a blown-account jump can never fire on another session's equity.
        const eq = resolveTradeAccountMetrics(account).equity;
        if (eq === null) return;

        // If equity drops to 0 or below from a previously positive state, switch instantly
        if (eq <= 0 && prevEquityRef.current !== null && prevEquityRef.current > 0) {
            // The Journal transition deliberately mirrors this externally supplied account state.
            setTabState({ selected: 'Journal', fallback: 'Journal' });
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
                        instrumentCatalog={historyInstrumentCatalog}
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
                            active={activeTab === 'History'}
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
                    <RetainedLazyFeature active={activeTab === 'Calendar'}><MemoCalendarTab active={activeTab === 'Calendar'} /></RetainedLazyFeature>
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
                    className="h-full min-h-0"
                    hidden={activeTab !== 'Company'}
                    aria-hidden={activeTab !== 'Company'}
                >
                    <RetainedLazyFeature active={activeTab === 'Company'}><MemoCompanyTab active={activeTab === 'Company'} /></RetainedLazyFeature>
                </div>

                <div
                    className="h-full min-h-0"
                    hidden={activeTab !== 'Alerts'}
                    aria-hidden={activeTab !== 'Alerts'}
                >
                    <RetainedLazyFeature active={activeTab === 'Alerts'}><MemoAlertsTab active={activeTab === 'Alerts'} /></RetainedLazyFeature>
                </div>

                {showReplayTab && (
                    <div
                        className="h-full min-h-0"
                        hidden={activeTab !== 'Replay'}
                        aria-hidden={activeTab !== 'Replay'}
                    >
                        <RetainedLazyFeature active={activeTab === 'Replay'}><ReplayTradingTab /></RetainedLazyFeature>
                    </div>
                )}

                {isMailboxTabEnabled() && (
                    <div
                        className="h-full min-h-0"
                        hidden={activeTab !== 'Mailbox'}
                        aria-hidden={activeTab !== 'Mailbox'}
                    >
                        <RetainedLazyFeature active={activeTab === 'Mailbox'}>
                            <MemoMailboxTab active={activeTab === 'Mailbox'} />
                        </RetainedLazyFeature>
                    </div>
                )}
            </div>

            {/* Bottom Tabs */}
            <div
                className="rtx-bottom-dock__tabs relative flex h-[30px] min-h-[30px] max-h-[30px] flex-nowrap items-stretch overflow-hidden bg-[#080c18] border-t border-zinc-700/80 select-none p-0"
                data-dock-inner-header="true"
            >
                <div className="rtx-bottom-dock__tab-content flex h-full w-full flex-1 min-w-0 items-stretch overflow-hidden">
                <div className="rtx-dock-tab-scroller flex h-full flex-1 min-w-0 flex-nowrap items-stretch overflow-x-auto overflow-y-hidden">
                    {getVisibleBottomDockTabs(isReplayActive).map((tab) => {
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
                                    else if (tab.id === 'Mailbox') void mailFeature.preload().catch(() => undefined);
                                }}
                                onFocus={() => {
                                    if (tab.id === 'History') void historyFeature.preload().catch(() => undefined);
                                    else if (tab.id === 'Journal') void journalTabFeature.preload().catch(() => undefined);
                                    else if (tab.id === 'Mailbox') void mailFeature.preload().catch(() => undefined);
                                }}
                                onClick={() => {
                                    if (unavailableReason) return;
                                    selectTab(tab.id);
                                }}
                                className={`rtx-dock-tab inline-flex shrink-0 h-full items-center justify-center gap-1 px-4 text-[12px] font-normal leading-none whitespace-nowrap rounded-none border-r border-zinc-800 border-t-0 transition-colors duration-75 relative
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

export { ToolboxTab };
