import { useGuestMarketData } from './hooks/useGuestMarketData';
import { useBrokerAccountSessionScope } from './hooks/useBrokerAccountSessionScope';
import { useBrokerMarketScope } from './hooks/useBrokerMarketScope';
import { useGuestChartLoginContinuity } from './hooks/useGuestChartLoginContinuity';
import { getActiveChartMarketSourceIdentity } from './utils/chartLoginTransition';
import { getLogoUrl, getWebTerminalTitle, isSameTerminalLabel, useTerminalBrokerInfo } from './hooks/useTerminalTitle';
import { buildBrokerDirectoryLogoUrl } from './components/BrokerLogoImage';
import { brokerDisplayName } from './services/brokerDisplayName';
import { applyBrokerChrome, getLoginTitle } from './services/brokerPresentation';
import { getBackendTarget, getRuntimeBrokerConfiguration } from './config/backendTarget.js';
import { ChartSymbolDropdown } from './components/ChartSymbolDropdown';
import { translateUi } from './hooks/useUiTranslation';
import { feedbackLabel, feedbackValue, feedbackSymbol, type UiMessage } from './utils/uiFeedback';
import { isFramelessElectronDesktopShell } from './utils/webRuntime';
import { lazy, Suspense, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { WelcomeTerminal } from './startup/WelcomeTerminalEntry';
import {
  completeTradingAuthentication,
  hasAuthenticatedTradingSession,
  requireNewOrderAuth,
  TRADING_AUTH_REQUEST_EVENT,
  type TradingAuthIntent,
} from './services/tradingAuthGate';

import { DockWorkspace } from './components/dock/DockWorkspace';
import { TerminalViewport } from './components/layout/TerminalViewport';
import { useDockLayoutStore } from './store/useDockLayoutStore';
import { useDrawingSidebarStore } from './store/useDrawingSidebarStore';
import type { ChartType, Timeframe } from './types/chart';
import { DEFAULT_CHART_SYMBOL, DEFAULT_CHART_TIMEFRAME } from './constants/chartDefaults';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OrderPanelDialog } from './components/OrderPanelDialog';
// Separate import: loginRuntime.contract pins the component import line above.
import { resolveOrderPanelSide, type OrderType } from './components/OrderPanelDialog';
import { AlertsContainer } from './components/AlertsContainer';
import { commitPartialPositionClose, getPositionCloseScope, markPositionsClosed, unmarkPositionsClosed, useAppStore, type Account, type Position } from './store/useAppStore';
import { isReadOnlyAccountSession } from './services/readOnlySession';
import { useMarketDataStore } from './store/useMarketDataStore';
import { terminateWorker } from './services/aggregationWorkerManager';
import { refreshAllConnections } from './services/connectionRefresh';
import { captureTradeOrderIntent } from './services/orderLatencyTelemetry';
import { WS_ENDPOINTS } from './config/api';
import { useWebSocket } from './hooks/useWebSocket';
import { useActiveMarketSymbols, useMarketInstruments } from './hooks/useLiveMarketData';
import { getCachedSymbolMarketStatus, useSymbolMarketStatus } from './hooks/useSymbolMarketStatus';
import {
  getUniqueSymbolNames as getAllowedSymbolNames,
  normalizeSymbolName,
  pickPreferredChartSymbol,
  resolveAuthorizedChartSymbol,
} from './utils/symbolEligibility';
import { selectDefaultMarketWatchSymbols } from './utils/marketWatchGroups';
import { preloadPublicStartupHistory } from './startup/publicHistoryPrefetch';
import {
  isAccountSymbolUniverseActive,
  resolveChartEligibleSymbolNames,
  resolveTradeEligibleSymbolNames,
} from './utils/accountSymbolUniverse';
import {
  buildChartSelectionReconciliationKey,
  getChartSelectionDiagnosticAttributes,
  getChartSelectionReadinessSnapshot,
  shouldMountChartRuntime,
} from './utils/chartSelectionReadiness';
export {
  // eslint-disable-next-line react-refresh/only-export-components -- keep existing App re-export intact for callers
  normalizeRealtimeTick,
  // eslint-disable-next-line react-refresh/only-export-components -- keep existing App re-export intact for callers
  parseTickPayloads,
} from './features/trading/runtime/marketTickNormalization';
import {
  isAuthenticatedSessionHandoffValid,
  type AuthenticatedSessionHandoff,
} from './startup/authenticatedSessionHandoff';
import { TerminalLoadFallback } from './startup/TerminalLoadFallback';
import { TerminalStartupBoundary } from './startup/TerminalStartupBoundary';
import { useBrokerConfigWarmup } from './startup/brokerConfigWarmup';

import { useLastSymbolStore } from './store/useLastSymbolStore';
import { resolveOpenOrderTargetSymbol, selectTradeDefaults, useSettingsStore } from './store/useSettingsStore';
import { useAutoCloseMonitor } from './hooks/useAutoCloseMonitor';
import { api } from './services/api';
import {
  getActiveBinaryTcpOrderCount,
  isBinaryTcpOrderEnabled,
} from './services/binaryTcpOrderClient';
import { tradingV2Api } from './api/trade';
import { dispatchTradeOverlayCloseState, type TradeOverlayCloseSnapshotPayload } from './services/tradeOverlayHistory';
import { formatOrderError } from './utils/orderError';
import { refreshHistoryAfterFill } from './app/trading/tradeHistoryFreshness';
import { describeProtectionRefusal } from './utils/orderError';
import { handleStalePositionRefusal } from './utils/stalePositionRefusal';
import { readTradeValidationQuote } from './services/tradeValidationQuote';
import { readKnownPriceDigits } from './utils/tradeLevelDrag';
import { readRegisteredSymbolPriceSpec } from './services/dailyChangePriceModeRegistry';
import {
  CHART_POSITION_ACTION_EVENT,
  dispatchChartPositionModify,
  type ChartPositionActionDetail,
} from './utils/chartTradeControls';
import { getSharedChartTrade } from './utils/tradeShareLink';
import { closePositionsLocalFirst } from './services/localFirstCloseCoordinator';
import { getActiveChartSource, getActiveChartSourceId, subscribeActiveChartSource } from './services/activeChartSource';
import {
  getCommittedBrokerAccountSessionScope,
  getCommittedBrokerAccountSessionScopeKey,
  onCommittedBrokerAccountSessionScopeChange,
} from './services/brokerSession';
import { ORDER_FEEDBACK_EVENT } from './contracts/terminalEvents';
import {
  createSessionScopedTicketKey,
  createTradeOperationContext,
  isSameTradeOperationContext,
  type TradeOperationContext,
} from './features/trading/session/tradeOperationContext';
import {
  getStoredAuthToken,
  getStoredTokenExpiryMs,
  hasTokenExpiryElapsed,
} from './app/session/authSessionStorage';
import { parsePositiveLogin as parsePositiveInt, readStoredActiveAccountLogin } from './app/session/sessionIdentity';
import { useAppSessionLifecycle } from './app/session/useAppSessionLifecycle';
import {
  type OptimisticCloseReconcileOptions,
  type RefreshPositionsOptions,
  type TradeRestRead,
} from './app/trading/tradeRuntimeContracts';
import {
  backendCloseProfit,
  buildTradeOverlayCloseSnapshots,
  normalizePositions,
  toV2Timeframe,
} from './app/trading/positionRuntime';
import { publishOrderFeedback, type OrderFeedbackDetail } from './app/trading/orderFeedback';
import { useOrderExecution } from './app/trading/useOrderExecution';
import { useTradeRefreshController } from './app/trading/useTradeRefreshController';
import { FloatingTerminalPanels } from './app/ui/FloatingTerminalPanels';
import { useFloatingTerminalPanels } from './app/ui/useFloatingTerminalPanels';
import { useTradeStreamRuntime } from './app/trading/useTradeStreamRuntime';
import { useServerPriceAlertMonitor } from './services/serverPriceAlertMonitor';
import { useAccountSnapshotRuntime } from './app/trading/useAccountSnapshotRuntime';
import {
  useTerminalCommandEvents,
  type ChartObjectsTarget,
  type ChartSymbolPickerState,
  type PrintChartRequest,
} from './app/ui/useTerminalCommandEvents';
import { IndicatorNavigatorHost } from './components/IndicatorNavigatorHost';
import { ChartModifyPositionDialogHost } from './components/ChartModifyPositionDialogHost';

// Layout Components
import { TopToolbar } from './components/layout/TopToolbar';
import { AnnotationEditor } from './drawing-tools/AnnotationEditor';
import { AnnotationTableCellEditor } from './drawing-tools/AnnotationTableCellEditor';
import { useKeepDrawingController } from './drawing-tools/keepDrawingController';
import {
  FavoriteDrawingToolsToolbar,
  WebDrawingSelectionToolbar,
  WebDrawingToolsRail,
} from './drawing-tools';
import { drawingSyncService } from './services/drawingSyncService';
import { StatusBar } from './components/layout/StatusBar';
import { UpdateBanner } from './components/layout/UpdateBanner';
import { ConfirmDialog } from './components/ui/ConfirmDialog';
import { BulkCloseConfirmDialog } from './components/ui/BulkCloseConfirmDialog';
import { OneClickDisclaimerDialog } from './components/ui/OneClickDisclaimerDialog';
import { confirmBulkCloseForSession } from './features/trading/mutations/confirmBulkCloseForSession';
import { useBulkCloseConfirmStore } from './store/useBulkCloseConfirmStore';
import { useConfirmStore } from './store/useConfirmStore';
import { isOneClickTradingAccepted, useOneClickDisclaimerStore } from './store/useOneClickDisclaimerStore';
import { useChartSettingsStore } from './store/useChartSettingsStore';
import {
  getActiveChartCommandTarget,
  getPanelIdFromChartContextId,
} from './services/chartCommandTarget';
import { applyChartTimeframeCommand } from './services/chartTimeframeCommand';
import { getDockPanelChartType } from './services/chartTypeCommand';
import { changeChartPanelSymbol, findChartPanelById, getChartPanelSymbolUpdates, requestActiveChartSymbolChange } from './services/chartPanelNavigation';
import { hasArrangedChartWindows } from './utils/chartSymbolTabs';
import {
  normalizePersistedTimeframe,
  readPersistedTimeframe,
  writePersistedTimeframe,
} from './utils/chartTimeframePersistence';
import {
  readSessionBoolean,
  readSessionRaw,
  SESSION_VIEW_KEYS,
  subscribeWorkspaceViewReset,
  writeSessionBoolean,
} from './services/sessionViewState';

// Services
import { windowManager, type LayoutMode } from './services/windowManager';

// Command Bus
import { CommandBusProvider } from './contexts/CommandBusContext';
import { commandBus } from './services/commandBus';

// Keyboard Shortcuts
import { KeyboardShortcutProvider } from './contexts/KeyboardShortcutContext';
import { GlobalShortcuts } from './components/GlobalShortcuts';

// Notifications
import { useNotifications } from './hooks/useNotifications';
import { ToastContainer } from './components/notifications/Toast';
import { ActionFeedbackToast, resolveActionFeedbackDurationMs, resolveActionFeedbackTone, type ActionFeedbackNotice, type ActionFeedbackType } from './components/notifications/ActionFeedbackToast';
import { getPositionCloseOutcome, type PositionCloseReport } from './components/notifications/positionCloseReport';
import { useCommittedCallback } from './hooks/useCommittedCallback';
import { LazyLastSymbolPanel, LazyAccountPanel,
  LazyChartPropertiesDialog, LazyChartObjectsDialog, LazySaveWorkspaceDialog,
  LazySymbolsDialog, useTerminalFeatureWarmup } from './startup/terminalFeatures';

const TradeAuthDialog = lazy(() => import('./components/TradeAuthDialog').then(module => ({ default: module.TradeAuthDialog })));
// dealing begin
const LazyDealingShellHost = lazy(() =>
  import('./components/dealing/DealingShellHost').then((module) => ({
    default: module.DealingShellHost,
  })),
);
// dealing end

const toSettingsChartType = (chartType: ChartType) => {
  if (chartType === 'bar') return 'Bar' as const;
  if (chartType === 'line') return 'Line' as const;
  if (chartType === 'area') return 'Area' as const;
  return 'Candlesticks' as const;
};

const SELECTED_SYMBOL_STORAGE_KEY = 'rtx5_selected_symbol';

const readPersistedSelectedSymbol = (): string => {
  try {
    return normalizeSymbolName(localStorage.getItem(SELECTED_SYMBOL_STORAGE_KEY));
  } catch {
    return '';
  }
};

const writePersistedSelectedSymbol = (symbol: unknown): string => {
  const normalized = normalizeSymbolName(symbol);
  if (!normalized) return '';
  try {
    localStorage.setItem(SELECTED_SYMBOL_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage write errors
  }
  return normalized;
};

interface AppProps {
  initialSessionHandoff?: AuthenticatedSessionHandoff | null;
  onSessionEnded?: () => void;
}

function App({ initialSessionHandoff = null, onSessionEnded }: AppProps = {}) {
  // Public quotes and charts before login, in the browser and in RTX5-Terminal64.exe alike.
  const guestMarketAccess = true;
  const drawingSidebarVisible = useDrawingSidebarStore((state) => state.visible);
  const [webRailMenuSlot, setWebRailMenuSlot] = useState<HTMLDivElement | null>(null);
  useKeepDrawingController(!isFramelessElectronDesktopShell());

  // A fresh handoff exists only in memory and only after WelcomeTerminal has
  // validated the response and committed the token. It is never restored from
  // storage, so hard reloads still use the normal server-validation path.
  const [freshSessionHandoff] = useState(() => (
    isAuthenticatedSessionHandoffValid(initialSessionHandoff, {
      storedToken: getStoredAuthToken(),
    }) ? initialSessionHandoff : null
  ));

  // Mount the SL/TP refresh supervisor; broker/backend owns actual stop execution.
  useAutoCloseMonitor(500);

  // Start closed and restore only after a validated token or active authenticated store session.
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    const state = useAppStore.getState();
    const expiryMs = state.tokenExpiresAt || getStoredTokenExpiryMs();
    return Boolean(
      freshSessionHandoff ||
      state.isAuthenticated &&
      parsePositiveInt(state.accountId || undefined) &&
      !hasTokenExpiryElapsed(expiryMs)
    );
  });
  const guestMode = !isAuthenticated;
  const [isAutoAuthenticating, setIsAutoAuthenticating] = useState(() => {
    if (isAuthenticated) return false;
    const state = useAppStore.getState();
    const targetLogin = readStoredActiveAccountLogin() || state.accountId
      || localStorage.getItem('rtx_saved_username')
      || localStorage.getItem('rtx_last_login');
    const token = localStorage.getItem('auth_token') || sessionStorage.getItem('auth_token');
    const refreshToken = localStorage.getItem('refresh_token') || sessionStorage.getItem('refresh_token');
    return Boolean(targetLogin && (token || refreshToken));
  });
  const [initialTradeSnapshotSettledFor, setInitialTradeSnapshotSettledFor] = useState('');
  useGuestMarketData(guestMarketAccess && !isAuthenticated && !isAutoAuthenticating);
  const hasInitialAccountSnapshot = useAppStore(state => state.account !== null);
  const [selectedSymbol, setSelectedSymbol] = useState<string>(() => (
    readPersistedSelectedSymbol() || DEFAULT_CHART_SYMBOL
  ));
  const [positions, setPositions] = useState<Position[]>([]);
  const [, setAccount] = useState<Account | null>(null);
  const [, setOrders] = useState<unknown[]>([]);
  const [, setLedger] = useState<unknown[]>([]);
  const [volume, setVolume] = useState(0.01);
  const [chartType, setChartType] = useState<ChartType>(() => {
    const saved = localStorage.getItem('rtx5_chart_type');
    return (saved as ChartType) || 'candlestick';
  });
  const [timeframe, setTimeframe] = useState<Timeframe>(() => (
    readPersistedTimeframe() || DEFAULT_CHART_TIMEFRAME
  ));
  const commitSelectedTimeframe = useCallback((nextTimeframe: unknown): Timeframe | null => {
    const normalized = writePersistedTimeframe(nextTimeframe);
    if (!normalized) return null;
    setTimeframe(normalized);
    return normalized;
  }, []);
  const [dockHeight, setDockHeight] = useState(() => {
    const saved = localStorage.getItem('dockHeight');
    return saved ? parseInt(saved, 10) : 250;
  });
  const [accountId, setAccountId] = useState<string>(() => freshSessionHandoff?.accountId || '');
  const activeAccountDataRef = useRef<number | null>(null);
  const accountIdRef = useRef(accountId);
  const isAuthenticatedRef = useRef(isAuthenticated);
  const lastObservedAuthTokenRef = useRef<string | null>(getStoredAuthToken());
  const sessionRestoreStartedRef = useRef(false);
  const authSessionGenerationRef = useRef(0);
  const lastTradeWsMessageAtRef = useRef(0);
  const positionsStreamVersionRef = useRef(0);
  const serverClosedTicketsRef = useRef<Set<number>>(new Set());
  const tradeDataVersionRef = useRef(0);
  const localTradeDataVersionRef = useRef(0);
  const optimisticClosedTicketsRef = useRef<Set<number>>(new Set());
  const optimisticClosedTicketsScopeRef = useRef(getPositionCloseScope());
  const activeMarketSnapshot = useActiveMarketSymbols();
  const marketInstrumentsSnapshot = useMarketInstruments(!isAutoAuthenticating);
  const {
    symbols: activeMarketSymbols,
    settled: activeMarketSymbolsSettled,
    current: activeMarketSymbolsCurrent,
  } = activeMarketSnapshot;
  const didApplyLiveChartPreferenceRef = useRef(false);
  const dockLayout = useDockLayoutStore(state => state.layout);
  const [restoredLayoutAccountId, setRestoredLayoutAccountId] = useState('');
  const [hasAppliedLiveChartPreference, setHasAppliedLiveChartPreference] = useState(false);
  const [committedChartSelectionKey, setCommittedChartSelectionKey] = useState('');
  const selectedMarketStatus = useSymbolMarketStatus(selectedSymbol, {
    enabled: (isAuthenticated || guestMode) && Boolean(selectedSymbol),
  });


  useEffect(() => {
    didApplyLiveChartPreferenceRef.current = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resets chart readiness latches when auth or accountId changes before downstream readiness effects settle
    setHasAppliedLiveChartPreference(false);
    setCommittedChartSelectionKey('');
  }, [accountId, isAuthenticated]);

  const clearLocalAccountState = useCallback(() => {
    activeAccountDataRef.current = null;
    accountIdRef.current = '';
    isAuthenticatedRef.current = false;
    optimisticClosedTicketsRef.current.clear();
    serverClosedTicketsRef.current.clear();
    setAccount(null);
    setPositions([]);
    setOrders([]);
    setLedger([]);
  }, []);

  const { handleLoginSuccess } = useAppSessionLifecycle({
    freshSessionHandoff,
    isAuthenticated,
    setIsAuthenticated,
    setIsAutoAuthenticating,
    accountId,
    setAccountId,
    accountIdRef,
    isAuthenticatedRef,
    lastObservedAuthTokenRef,
    sessionRestoreStartedRef,
    authSessionGenerationRef,
    clearLocalAccountState,
    onSessionEnded,
  });
  const getLiveTradingLogin = useCallback(() => {
    const state = useAppStore.getState();
    if (!isAuthenticatedRef.current && !state.isAuthenticated) return null;

    const authenticatedStoreLogin = state.isAuthenticated
      ? parsePositiveInt(state.accountId || undefined)
      : null;
    return authenticatedStoreLogin || parsePositiveInt(accountIdRef.current || undefined);
  }, []);

  const getAcceptedChannelLogin = useCallback((channel?: string): number | null => {
    if (!isAuthenticatedRef.current) return null;

    const liveLogin = getLiveTradingLogin();
    if (!liveLogin) return null;

    const match = /^(?:account|metrics|positions|orders|deals|state)\.([1-9]\d*)$/.exec(channel ?? '');
    if (!match || match[1] !== String(liveLogin)) return null;
    return liveLogin;
  }, [getLiveTradingLogin]);

  const captureTradeOperationContext = useCallback((expectedLogin?: number): TradeOperationContext | null => {
    const login = expectedLogin ?? getLiveTradingLogin();
    if (!login || (!isAuthenticatedRef.current && !hasAuthenticatedTradingSession())) return null;
    return createTradeOperationContext(
      getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope()),
      login,
      authSessionGenerationRef.current,
    );
  }, [getLiveTradingLogin]);

  const isTradeOperationContextCurrent = useCallback((expected: TradeOperationContext): boolean => {
    const current = captureTradeOperationContext();
    return isSameTradeOperationContext(expected, current);
  }, [captureTradeOperationContext]);

  const markTradeWsMessage = useCallback(() => {
    lastTradeWsMessageAtRef.current = Date.now();
    tradeDataVersionRef.current += 1;
  }, []);

  const syncOptimisticCloseScope = useCallback(() => {
    const currentScope = getPositionCloseScope();
    if (optimisticClosedTicketsScopeRef.current === currentScope) return;
    optimisticClosedTicketsScopeRef.current = currentScope;
    optimisticClosedTicketsRef.current.clear();
    serverClosedTicketsRef.current.clear();
  }, []);

  const markLocalTradeMutation = useCallback((ticketIds: number[] = []) => {
    syncOptimisticCloseScope();
    tradeDataVersionRef.current += 1;
    localTradeDataVersionRef.current += 1;
    ticketIds.forEach((ticketId) => {
      if (Number.isFinite(ticketId)) {
        optimisticClosedTicketsRef.current.add(ticketId);
      }
    });
    // Closing tickets must not be retained on the chart as "recently opened".
    markPositionsClosed(ticketIds);
  }, [syncOptimisticCloseScope]);

  const clearOptimisticClosedTickets = useCallback((ticketIds: number[], expectedScope: number) => {
    if (expectedScope !== getPositionCloseScope()) return;
    syncOptimisticCloseScope();
    ticketIds.forEach((ticketId) => optimisticClosedTicketsRef.current.delete(ticketId));
    unmarkPositionsClosed(ticketIds, expectedScope);
  }, [syncOptimisticCloseScope]);

  const markServerClosedTickets = useCallback((ticketIds: number[] = []) => {
    syncOptimisticCloseScope();
    ticketIds.forEach((ticketId) => {
      if (Number.isFinite(ticketId)) {
        optimisticClosedTicketsRef.current.add(ticketId);
        serverClosedTicketsRef.current.add(ticketId);
      }
    });
    markPositionsClosed(ticketIds);
  }, [syncOptimisticCloseScope]);

  const reconcileOptimisticClosedPositions = useCallback((normalized: Position[], options: OptimisticCloseReconcileOptions = {}) => {
    syncOptimisticCloseScope();
    normalized = normalized.filter(position => !serverClosedTicketsRef.current.has(position.id));
    const optimisticTickets = optimisticClosedTicketsRef.current;
    if (optimisticTickets.size === 0) return normalized;

    if (options.clearConfirmedAbsent) {
      const returnedTickets = new Set(normalized.map((position) => position.id));
      optimisticTickets.forEach((ticketId) => {
        if (!returnedTickets.has(ticketId)) {
          optimisticTickets.delete(ticketId);
        }
      });
    }

    if (optimisticTickets.size === 0) return normalized;
    return normalized.filter((position) => !optimisticTickets.has(position.id));
  }, [syncOptimisticCloseScope]);

  const beginTradeRestRead = useCallback((): TradeRestRead => ({
    startedAt: Date.now(),
    startedVersion: tradeDataVersionRef.current,
    startedLocalMutationVersion: localTradeDataVersionRef.current,
  }), []);

  const isStaleTradeRestRead = useCallback((request: TradeRestRead, options: RefreshPositionsOptions = {}) => {
    if (localTradeDataVersionRef.current > request.startedLocalMutationVersion) return true;
    if (options.allowWsCommit) return false;
    return lastTradeWsMessageAtRef.current > request.startedAt
      || tradeDataVersionRef.current > request.startedVersion;
  }, []);

  // Sync chart type to localStorage so it applies instantly on next chart open
  useEffect(() => {
    localStorage.setItem('rtx5_chart_type', chartType);
  }, [chartType]);

  // Last Symbol Panel visibility (reactive)
  const lastSymbolPanelVisible = useLastSymbolStore((s) => s.panelVisible);

  // Restore LastSymbolPanel visibility across page refreshes (via sessionStorage),
  // while starting hidden on a fresh launch or after Reset Layout.
  useEffect(() => {
    const savedVisible = readSessionBoolean(SESSION_VIEW_KEYS.lastSymbolPanelVisible, false);
    useLastSymbolStore.getState().setPanelVisible(savedVisible);
    return useLastSymbolStore.subscribe((state) => {
      writeSessionBoolean(SESSION_VIEW_KEYS.lastSymbolPanelVisible, state.panelVisible);
    });
  }, []);

  // Restore a maximized chart panel across page refreshes after the boot layout settles.
  useEffect(() => {
    const savedMaximized = readSessionRaw(SESSION_VIEW_KEYS.maximizedPanelId);
    if (savedMaximized) {
      useDockLayoutStore.getState().setPanelMaximized(savedMaximized, true);
    }
  }, [isAuthenticated, accountId]);

  // Reset Layout returns chart timeframe, chart type, and dock height to defaults.
  useEffect(() => subscribeWorkspaceViewReset(() => {
    setTimeframe(DEFAULT_CHART_TIMEFRAME);
    setChartType('candlestick');
    setDockHeight(250);
    const store = useDockLayoutStore.getState();
    const resetTarget = findChartPanelById(store.layout, 'chart-default-container');
    if (resetTarget) {
      const panelSymbol = normalizeSymbolName(resetTarget.props?.symbol) || selectedSymbol || DEFAULT_CHART_SYMBOL;
      store.updatePanelProps(resetTarget.id, {
        title: `${panelSymbol || 'Chart'},${DEFAULT_CHART_TIMEFRAME}`,
        props: { timeframe: DEFAULT_CHART_TIMEFRAME, chartType: 'candlestick' },
      });
    }
    commandBus.dispatch({ type: 'SET_TIMEFRAME', payload: { timeframe: DEFAULT_CHART_TIMEFRAME } });
    commandBus.dispatch({ type: 'SET_CHART_TYPE', payload: { chartType: 'candlestick' } });
  }), [selectedSymbol]);

  // UI State
  const floatingPanels = useFloatingTerminalPanels(selectedSymbol);
  const {
    showDOM,
    setShowDOM,
    domSymbol,
    openDOM,
    setShowDataWindow,
  } = floatingPanels;
  const [showAccountPanel, setShowAccountPanel] = useState(false);
  const [showChartProperties, setShowChartProperties] = useState(false);
  const [chartPropsSymbol, setChartPropsSymbol] = useState('');
  const [chartPropsTimeframe, setChartPropsTimeframe] = useState('M1');
  const [chartPropsContextId, setChartPropsContextId] = useState<string | undefined>(undefined);
  const [chartObjectsTarget, setChartObjectsTarget] = useState<ChartObjectsTarget | null>(null);

  const allowedSymbolNames = useMemo(
    () => getAllowedSymbolNames(marketInstrumentsSnapshot.authorizedSymbols),
    [marketInstrumentsSnapshot.authorizedSymbols],
  );
  const authenticatedCatalogSymbolSet = useMemo(() => new Set(getAllowedSymbolNames([
    ...marketInstrumentsSnapshot.authorizedSymbols,
    ...marketInstrumentsSnapshot.disabledSymbols,
  ])), [marketInstrumentsSnapshot.authorizedSymbols, marketInstrumentsSnapshot.disabledSymbols]);
  const allSymbols = useMemo(() => marketInstrumentsSnapshot.symbols.filter((instrument) => (
    guestMode
    || marketInstrumentsSnapshot.accountCatalogStatus === 'loading'
    || authenticatedCatalogSymbolSet.has(normalizeSymbolName(instrument.symbol))
  )), [guestMode, marketInstrumentsSnapshot.accountCatalogStatus, authenticatedCatalogSymbolSet, marketInstrumentsSnapshot.symbols]);
  const hasLoadedSymbols = guestMode
    ? !marketInstrumentsSnapshot.loading && marketInstrumentsSnapshot.symbols.length > 0
    : marketInstrumentsSnapshot.authorizationSettled;
  const isLoadingSymbols = guestMode ? marketInstrumentsSnapshot.loading : isAuthenticated && !marketInstrumentsSnapshot.authorizationSettled;
  const marketCatalogSymbolNames = useMemo(
    () => getAllowedSymbolNames(marketInstrumentsSnapshot.symbols),
    [marketInstrumentsSnapshot.symbols],
  );
  // A logged-in account's universe is its own group catalogue (the hook
  // returns it as `symbols`, empty while loading). Charts never union the
  // public catalogue or raw feed for an account; guests keep that behaviour.
  const accountSymbolUniverseActive = isAccountSymbolUniverseActive(
    isAuthenticated,
    marketInstrumentsSnapshot.accountCatalogStatus,
  );
  const chartEligibleSymbolNames = useMemo(() => resolveChartEligibleSymbolNames({
    accountUniverseActive: accountSymbolUniverseActive,
    accountSymbols: marketCatalogSymbolNames,
    authorizedSymbols: allowedSymbolNames,
    publicSymbols: marketCatalogSymbolNames,
    activeFeedSymbols: activeMarketSymbols,
  }), [accountSymbolUniverseActive, activeMarketSymbols, allowedSymbolNames, marketCatalogSymbolNames]);
  const tradeEligibleSymbolNames = useMemo(() => resolveTradeEligibleSymbolNames({
    isAuthenticated,
    feedCurrent: activeMarketSymbolsCurrent,
    authorizedSymbols: allowedSymbolNames,
    activeFeedSymbols: activeMarketSymbols,
  }), [activeMarketSymbols, activeMarketSymbolsCurrent, allowedSymbolNames, isAuthenticated]);
  const chartEligibleSymbolsKey = chartEligibleSymbolNames.join(',');
  const chartSessionScope = useBrokerAccountSessionScope();
  const chartBrokerMarketScope = useBrokerMarketScope();
  const chartMarketSource = getActiveChartMarketSourceIdentity() || chartBrokerMarketScope;
  const guestChartLoginContinuity = useGuestChartLoginContinuity({
    enabled: guestMarketAccess,
    sessionScope: chartSessionScope,
    marketSource: chartMarketSource,
    guestReady: guestMode && (hasLoadedSymbols || marketCatalogSymbolNames.length > 0),
    accountCatalogPending: marketInstrumentsSnapshot.accountCatalogStatus === 'loading',
    layout: dockLayout,
    chartSymbols: chartEligibleSymbolNames,
    selectedSymbol,
    timeframe,
  });
  const chartEligibleSymbolSet = useMemo(() => new Set(chartEligibleSymbolNames), [chartEligibleSymbolNames]);
  const defaultMarketWatchSymbolNames = useMemo(
    () => selectDefaultMarketWatchSymbols(
      allSymbols.length > 0 ? allSymbols : chartEligibleSymbolNames,
      allSymbols,
      chartEligibleSymbolNames,
    ),
    [allSymbols, chartEligibleSymbolNames],
  );
  const preferredChartCandidateSymbolNames = useMemo(
    () => getAllowedSymbolNames([
      ...defaultMarketWatchSymbolNames,
      ...chartEligibleSymbolNames,
    ]),
    [chartEligibleSymbolNames, defaultMarketWatchSymbolNames],
  );
  const tradeEligibleSymbolSet = useMemo(() => new Set(tradeEligibleSymbolNames), [tradeEligibleSymbolNames]);
  // While an account catalogue loads, no public/feed symbol may seed chart
  // selection or rewrite saved chart panels.
  const hasLoadedChartSymbols = accountSymbolUniverseActive
    ? chartEligibleSymbolNames.length > 0 || marketInstrumentsSnapshot.authorizationSettled
    : hasLoadedSymbols
      || marketCatalogSymbolNames.length > 0
      || (activeMarketSymbolsCurrent && activeMarketSymbols.length > 0);
  useEffect(() => {
    if (!guestMode || !hasLoadedChartSymbols) return;
    const candidate = normalizeSymbolName(selectedSymbol) || preferredChartCandidateSymbolNames[0];
    if (candidate) {
      preloadPublicStartupHistory(candidate);
    }
  }, [guestMode, hasLoadedChartSymbols, preferredChartCandidateSymbolNames, selectedSymbol]);
  const hasLoadedTradeSymbols = activeMarketSymbolsSettled
    && activeMarketSymbolsCurrent
    && (hasLoadedSymbols || activeMarketSymbols.length > 0);

  const getAllowedSymbol = useCallback((symbol: unknown): string => {
    const normalized = normalizeSymbolName(symbol);
    if (!normalized || !hasLoadedTradeSymbols || tradeEligibleSymbolNames.length === 0) return '';
    return tradeEligibleSymbolSet.has(normalized) ? normalized : '';
  }, [hasLoadedTradeSymbols, tradeEligibleSymbolNames.length, tradeEligibleSymbolSet]);

  const getChartEligibleSymbol = useCallback((symbol: unknown): string => {
    if (!hasLoadedChartSymbols || chartEligibleSymbolNames.length === 0) return '';
    return resolveAuthorizedChartSymbol(symbol, chartEligibleSymbolNames);
  }, [chartEligibleSymbolNames, hasLoadedChartSymbols]);

  // Market Watch replaces the last clicked pane and retains its timeframe/type.
  const handleSymbolSelect = useCallback((symbol: string) => {
    const chartSymbol = getChartEligibleSymbol(symbol);
    if (!chartSymbol) return;
    writePersistedSelectedSymbol(chartSymbol);
    setSelectedSymbol(chartSymbol);
    requestActiveChartSymbolChange(chartSymbol);
  }, [getChartEligibleSymbol]);

  // A `#share=` deep link opens the shared trade's chart: switch to its
  // symbol and timeframe once the account's symbol list is available. The
  // chart itself draws the shared trade annotation from the same URL payload.
  const sharedTradeLinkAppliedRef = useRef(false);
  useEffect(() => {
    if (sharedTradeLinkAppliedRef.current || !isAuthenticated || !hasLoadedChartSymbols
      || !accountId || restoredLayoutAccountId !== accountId) return;
    const sharedTrade = getSharedChartTrade();
    if (!sharedTrade) return;
    sharedTradeLinkAppliedRef.current = true;
    const validTimeframes: Timeframe[] = [
      'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M10', 'M12', 'M15', 'M20', 'M30',
      'H1', 'H2', 'H3', 'H4', 'H6', 'H8', 'H12',
      'D1', 'W1', 'MN',
    ];
    if ((validTimeframes as string[]).includes(sharedTrade.timeframe)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- applies one-time #share= deep-link timeframe once account symbols and layout restore settle
      commitSelectedTimeframe(sharedTrade.timeframe);
    }
    handleSymbolSelect(sharedTrade.symbol);
  }, [accountId, commitSelectedTimeframe, handleSymbolSelect, hasLoadedChartSymbols, isAuthenticated, restoredLayoutAccountId]);

  const isChartCatalogAuthoritative = isAuthenticated
    ? marketInstrumentsSnapshot.chartCatalogCurrent === true
      && Boolean(accountId)
      && restoredLayoutAccountId === accountId
    : !isAutoAuthenticating
      && !marketInstrumentsSnapshot.loading
      && marketInstrumentsSnapshot.chartCatalogCurrent !== false;

  // Multi-Chart State (Now managed by DockManager)
  useEffect(() => {
    // Sync selected symbol to persistence
    if (!hasLoadedChartSymbols) return;
    const normalizedSelectedSymbol = normalizeSymbolName(selectedSymbol);
    const persistedSymbol = readPersistedSelectedSymbol();
    if (normalizedSelectedSymbol && chartEligibleSymbolSet.has(normalizedSelectedSymbol)) {
      if (isChartCatalogAuthoritative || !persistedSymbol || persistedSymbol === normalizedSelectedSymbol) {
        writePersistedSelectedSymbol(normalizedSelectedSymbol);
      }
      return;
    }
    if (
      isChartCatalogAuthoritative
      && chartEligibleSymbolNames.length > 0
      && (!persistedSymbol || !chartEligibleSymbolSet.has(persistedSymbol))
    ) {
      localStorage.removeItem(SELECTED_SYMBOL_STORAGE_KEY);
    }
  }, [
    chartEligibleSymbolNames.length,
    chartEligibleSymbolSet,
    hasLoadedChartSymbols,
    isChartCatalogAuthoritative,
    selectedSymbol,
  ]);

  useEffect(() => {
    writePersistedTimeframe(timeframe);
  }, [timeframe]);

  useEffect(() => {
    localStorage.setItem('rtx5_chart_type', chartType);
  }, [chartType]);

  // Bridge command bus SET_CHART_TYPE / SET_TIMEFRAME to React state
  useEffect(() => {
    const unsub1 = commandBus.subscribe('SET_CHART_TYPE', (payload) => {
      const chartPayload = payload as (typeof payload & { symbol?: string }) | undefined;
      const ct = chartPayload?.chartType;
      if (ct && ['candlestick', 'bar', 'line', 'area'].includes(ct)) {
        const runtimeChartType = ct as ChartType;
        const activeTarget = getActiveChartCommandTarget();
        const targetContextId = chartPayload?.targetContextId ?? activeTarget.targetContextId;
        const targetPanelId = getPanelIdFromChartContextId(targetContextId);
        const targetSymbol = chartPayload?.symbol ?? activeTarget.symbol;

        console.log('[App] Command bus SET_CHART_TYPE ->', runtimeChartType, targetContextId ?? 'global');
        if (targetPanelId) {
          useDockLayoutStore.getState().updatePanelProps(targetPanelId, {
            props: { chartType: runtimeChartType },
          });
        } else {
          setChartType(runtimeChartType);
        }

        const settingsStore = useChartSettingsStore.getState();
        if (targetSymbol) {
          settingsStore.updateSymbolProperty(targetSymbol, 'chartType', toSettingsChartType(runtimeChartType));
        } else {
          settingsStore.updateGlobalProperty('chartType', toSettingsChartType(runtimeChartType));
        }
      }
    });
    const unsub2 = commandBus.subscribe('SET_TIMEFRAME', (payload) => {
      if (!applyChartTimeframeCommand(payload, commitSelectedTimeframe)) return;
      const nextTimeframe = normalizePersistedTimeframe(payload?.timeframe);
      if (!nextTimeframe) return;
      const activeTarget = getActiveChartCommandTarget();
      const activePanelId = getPanelIdFromChartContextId(activeTarget.targetContextId);
      const targetPanelId = getPanelIdFromChartContextId(payload?.targetContextId) ?? payload?.panelId;
      const isForActivePanel = !targetPanelId || !activePanelId || targetPanelId === activePanelId;
      if (isForActivePanel && (!targetPanelId || findChartPanelById(useDockLayoutStore.getState().layout, targetPanelId))) {
        commitSelectedTimeframe(nextTimeframe);
      }
    });
    return () => { unsub1(); unsub2(); };
  }, [commitSelectedTimeframe]);

  // Order Panel State (scoped to the active auth/account session so login, logout,
  // or account switching can never show or leave the New Order dialog open by default).
  const currentOrderPanelSessionKey = `${isAuthenticated ? 'auth' : 'guest'}:${accountId}`;
  const [orderPanelStateOpen, setOrderPanelOpen] = useState(false);
  const [orderPanelSessionKey, setOrderPanelSessionKey] = useState('');
  const orderPanelOpen = orderPanelStateOpen && orderPanelSessionKey === currentOrderPanelSessionKey;
  const [orderPanelSymbol, setOrderPanelSymbol] = useState('');
  const [orderPanelPrice, setOrderPanelPrice] = useState({ bid: 0, ask: 0 });
  const [tradeAuthOpen, setTradeAuthOpen] = useState(false);
  const [tradeAuthInitialMode, setTradeAuthInitialMode] = useState<'choice' | 'login' | 'demo'>('choice');
  const [pendingTradeIntent, setPendingTradeIntent] = useState<TradingAuthIntent | null>(null);

  useEffect(() => {
    (window as Window & { __RTX_APP_ACTIVE__?: boolean }).__RTX_APP_ACTIVE__ = true;
    const handleTradingAuthRequest = (event: Event) => {
      const intent = (event as CustomEvent<TradingAuthIntent>).detail;
      setPendingTradeIntent(intent || null);
      setTradeAuthInitialMode('choice');
      setTradeAuthOpen(true);
    };
    const handleGeneralLoginRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ mode?: 'choice' | 'login' | 'demo' } | undefined>).detail;
      setPendingTradeIntent(null);
      setTradeAuthInitialMode(
        event.type === 'rtx:openLoginDialog' || detail?.mode === 'login'
          ? 'login'
          : detail?.mode === 'demo'
            ? 'demo'
            : 'choice',
      );
      setTradeAuthOpen(true);
    };
    window.addEventListener(TRADING_AUTH_REQUEST_EVENT, handleTradingAuthRequest);
    window.addEventListener('rtx:openTradeAuth', handleGeneralLoginRequest);
    window.addEventListener('rtx:openLoginDialog', handleGeneralLoginRequest);
    window.addEventListener('rtx:requestTradeLogin', handleGeneralLoginRequest);
    return () => {
      delete (window as Window & { __RTX_APP_ACTIVE__?: boolean }).__RTX_APP_ACTIVE__;
      window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, handleTradingAuthRequest);
      window.removeEventListener('rtx:openTradeAuth', handleGeneralLoginRequest);
      window.removeEventListener('rtx:openLoginDialog', handleGeneralLoginRequest);
      window.removeEventListener('rtx:requestTradeLogin', handleGeneralLoginRequest);
    };
  }, []);

  const handleTradeAuthClose = useCallback(() => {
    setTradeAuthOpen(false);
    setTradeAuthInitialMode('choice');
    setPendingTradeIntent(null);
  }, []);

  const handleTradeAuthenticated = useCallback((nextAccountId: string) => {
    completeTradingAuthentication(nextAccountId, pendingTradeIntent, {
      login: handleLoginSuccess,
      closeDialog: () => {
        setTradeAuthOpen(false);
        setTradeAuthInitialMode('choice');
      },
      clearIntent: () => setPendingTradeIntent(null),
    });
  }, [handleLoginSuccess, pendingTradeIntent]);

  // Layout Management
  const [, setLayoutMode] = useState<LayoutMode>('single');

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectCallbackRef = useRef<(() => void) | null>(null);

  // Notifications
  // eslint-disable-next-line react-hooks/refs -- passes legacy WebSocket ref snapshot to notifications hook without changing prop contract
  const { activeToasts } = useNotifications({ wsConnection: wsRef.current });
  // PERFORMANCE FIX: Removed global ticks subscription to prevent root re-renders
  // Access ticks via useAppStore.getState().ticks inside event handlers instead.

  // Persist dock height
  useEffect(() => {
    localStorage.setItem('dockHeight', dockHeight.toString());
  }, [dockHeight]);

  // Redundant persistence blocks removed (handled above)

  // Handle Escape key for closing order panel
  useEffect(() => {
    const handleCloseModal = () => {
      if (useOneClickDisclaimerStore.getState().isOpen) return;
      if (orderPanelOpen) {
        setOrderPanelOpen(false);
      }
    };

    window.addEventListener('close-modal', handleCloseModal);
    return () => window.removeEventListener('close-modal', handleCloseModal);
  }, [orderPanelOpen]);

  // Menus and registered keyboard shortcuts share the active chart action.
  useEffect(() => {
    const handleCloseActiveChart = () => {
      const activeSource = getActiveChartSource();
      const currentSymbol = activeSource?.symbol || useAppStore.getState().selectedSymbol;
      useDockLayoutStore.getState().closeActiveChart(currentSymbol, getPanelIdFromChartContextId(activeSource?.id) || undefined);
    };

    window.addEventListener('close-active-chart', handleCloseActiveChart);

    return () => {
      window.removeEventListener('close-active-chart', handleCloseActiveChart);
    };
  }, []);

  // Handle global menu actions


  // Subscribe to layout mode changes
  useEffect(() => {
    const unsubscribe = windowManager.subscribe((mode) => {
      setLayoutMode(mode);
    });
    return unsubscribe;
  }, []);

  // Every launch opens the shipped default arrangement while restoring the
  // last selected symbol and timeframe in web and desktop builds. Account
  // Restores saved per-account/guest dock layouts across reloads when present;
  // fresh launches/un-saved accounts open defaults, while same-source guest
  // logins keep the public chart already on the screen.
  const hasBootedLayoutRef = useRef(false);
  useEffect(() => {
    // A same-source guest login keeps its existing chart hosts and selection.
    // A new launch or account without a saved dock layout still opens defaults.
    if (!guestChartLoginContinuity.preserveGuestLayout) {
      const persistedSymbol = readPersistedSelectedSymbol();
      const restoredTimeframe = readPersistedTimeframe() || DEFAULT_CHART_TIMEFRAME;
      const layoutScope = isAuthenticated && accountId ? accountId : undefined;
      const restoredSavedLayout = useDockLayoutStore.getState().loadLayout(layoutScope);
      if (restoredSavedLayout) {
        const pickActiveOrFirstChart = (
          node: ReturnType<typeof useDockLayoutStore.getState>['layout']['root'],
        ): { symbol?: string; timeframe?: string } | null => {
          if (node.component === 'Chart') return (node.props as { symbol?: string; timeframe?: string } | undefined) ?? null;
          if (!Array.isArray(node.children)) return null;
          const ordered = node.activeTabId
            ? [...node.children].sort((a, b) => (a.id === node.activeTabId ? -1 : b.id === node.activeTabId ? 1 : 0))
            : node.children;
          for (const child of ordered) {
            const found = pickActiveOrFirstChart(child);
            if (found) return found;
          }
          return null;
        };
        const restoredChart = pickActiveOrFirstChart(useDockLayoutStore.getState().layout.root);
        const nextSymbol = (typeof restoredChart?.symbol === 'string' && restoredChart.symbol.trim())
          || persistedSymbol
          || DEFAULT_CHART_SYMBOL;
        const nextTimeframe = (typeof restoredChart?.timeframe === 'string' && restoredChart.timeframe.trim())
          || restoredTimeframe;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs React symbol/timeframe state with restored dock layout on auth/account boot
        setSelectedSymbol(nextSymbol);
        setTimeframe(nextTimeframe as Timeframe);
      } else {
        useDockLayoutStore.getState().resetToDefaultLayout();
        if (persistedSymbol) {
          useDockLayoutStore.getState().updatePanelProps('chart-default-container', {
            title: `${persistedSymbol},${restoredTimeframe}`,
            props: { symbol: persistedSymbol, timeframe: restoredTimeframe },
          });
          setSelectedSymbol(persistedSymbol);
        } else {
          if (restoredTimeframe !== DEFAULT_CHART_TIMEFRAME) {
            useDockLayoutStore.getState().updatePanelProps('chart-default-container', {
              title: `${DEFAULT_CHART_SYMBOL || 'Chart'},${restoredTimeframe}`,
              props: { timeframe: restoredTimeframe },
            });
          }
          setSelectedSymbol(DEFAULT_CHART_SYMBOL);
        }
        setTimeframe(restoredTimeframe);
      }
    }
    hasBootedLayoutRef.current = true;

    if (!isAuthenticated || !accountId) {
      setRestoredLayoutAccountId('');
      return;
    }

    setRestoredLayoutAccountId('');
    setRestoredLayoutAccountId(accountId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs strictly on auth/accountId transitions; re-running when preserveGuestLayout clears would reset retained guest charts
  }, [isAuthenticated, accountId]);

  useEffect(() => {
    if (!hasBootedLayoutRef.current) return;
    if (isAuthenticated && (!accountId || restoredLayoutAccountId !== accountId)) return;
    useDockLayoutStore.getState().saveLayout(isAuthenticated && accountId ? accountId : undefined);
  }, [dockLayout, isAuthenticated, accountId, restoredLayoutAccountId]);

  // Broker config warmup — operating values come from the broker's own
  // /api/v2/broker/config document (white-label: no per-broker literals in
  // code). The shared warmup primes that document on startup through the
  // neutral-fallback normalization; each consumer holds its own normalized
  // read, so this owns no UI state.
  useBrokerConfigWarmup();

  const {
    refreshPositions,
    refreshOrdersAndHistory,
    postTradeRefresh,
  } = useTradeRefreshController({
    getLiveTradingLogin,
    beginTradeRestRead,
    isStaleTradeRestRead,
    reconcileOptimisticClosedPositions,
    accountIdRef,
    isAuthenticatedRef,
    positionsStreamVersionRef,
    setOrders,
  });


  const closingTicketsRef = useRef<Set<string>>(new Set());
  const bulkCloseInFlightScopesRef = useRef<Set<string>>(new Set());
  const idlePostTradeSyncTimerRef = useRef<number | null>(null);

  const scheduleIdlePostTradeSync = useCallback((loginId: number, includeHistory = false) => {
    if (typeof window === 'undefined') return;
    if (idlePostTradeSyncTimerRef.current !== null) {
      window.clearTimeout(idlePostTradeSyncTimerRef.current);
      idlePostTradeSyncTimerRef.current = null;
    }
    const attemptSync = () => {
      idlePostTradeSyncTimerRef.current = null;
      if (!isAuthenticatedRef.current || getLiveTradingLogin() !== loginId) return;
      if (getActiveBinaryTcpOrderCount() > 0) {
        idlePostTradeSyncTimerRef.current = window.setTimeout(attemptSync, 500);
        return;
      }
      postTradeRefresh.refreshPositions(loginId, { allowWsCommit: true });
      if (includeHistory) {
        postTradeRefresh.refreshOrdersAndHistory(loginId).catch((err) =>
          console.error('[Trade] Failed to refresh orders/history after binary trade:', err),
        );
      }
    };
    idlePostTradeSyncTimerRef.current = window.setTimeout(attemptSync, 1500);
  }, [getLiveTradingLogin, postTradeRefresh]);

  useEffect(() => () => {
    if (idlePostTradeSyncTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(idlePostTradeSyncTimerRef.current);
      idlePostTradeSyncTimerRef.current = null;
    }
  }, []);

  const handleClosePosition = async (
    id: number,
    volumeOrOptions?: number | { showFailureFeedback?: boolean; intentAtMs?: number },
    maybeOptions: { showFailureFeedback?: boolean; intentAtMs?: number } = {},
  ): Promise<boolean> => {
    if (isReadOnlyAccountSession()) {
      publishOrderFeedback([feedbackLabel('Read-only investor session — trading is disabled')], 'warning');
      return false;
    }
    const requestedVolume = typeof volumeOrOptions === 'number' ? volumeOrOptions : undefined;
    const {
      showFailureFeedback = true,
      intentAtMs: providedIntentAtMs,
    } = (typeof volumeOrOptions === 'object' && volumeOrOptions !== null ? volumeOrOptions : maybeOptions);
    const intentAtMs = typeof providedIntentAtMs === 'number' && Number.isFinite(providedIntentAtMs)
      ? providedIntentAtMs
      : captureTradeOrderIntent();
    const closeLogin = getLiveTradingLogin();
    const closeSessionScope = getCommittedBrokerAccountSessionScopeKey(
      getCommittedBrokerAccountSessionScope(),
    );
    if (!closeLogin) {
      if (showFailureFeedback) {
        publishOrderFeedback(
          [feedbackLabel('Close position'), feedbackValue(` #${id}: `), feedbackLabel('Failed'), feedbackValue(' — '), feedbackLabel('No trading account is selected. Please sign in again.')],
          'error',
        );
      }
      return false;
    }
    const closeTicketKey = createSessionScopedTicketKey(closeSessionScope, id);
    // Guard against double-click: skip if already closing this ticket
    if (closingTicketsRef.current.has(closeTicketKey)) {
      console.log(`[App] Close already in progress for ticket ${id}, skipping duplicate`);
      return false;
    }
    closingTicketsRef.current.add(closeTicketKey);

    const closingPositions = useAppStore.getState().positions.filter((position) => Number(position.id) === id) as Position[];
    const existingPos = closingPositions[0];
    const existingPosVolume = Number(
      existingPos?.volume ?? existingPos?.volume_lots ?? existingPos?.lots ?? existingPos?.quantity ?? 0,
    );
    const partialVol = typeof requestedVolume === 'number'
      && Number.isFinite(requestedVolume)
      && requestedVolume > 0
      && (!(existingPosVolume > 0) || requestedVolume < existingPosVolume - 1e-8)
      ? requestedVolume
      : undefined;
    const closeSnapshots = buildTradeOverlayCloseSnapshots(closingPositions);
    const closeMarkerScope = getPositionCloseScope();
    const isCurrentCloseSession = () => Boolean(
      closeLogin
      && isAuthenticatedRef.current
      && getLiveTradingLogin() === closeLogin
      && getPositionCloseScope() === closeMarkerScope
      && getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope()) === closeSessionScope
    );
    const publishSingleCloseFailure = (failureReason: string) => {
      if (!showFailureFeedback) return;
      publishOrderFeedback(
        [feedbackLabel('Close position'), feedbackValue(` #${id}: `), feedbackLabel('Failed'), feedbackValue(failureReason ? ` — ${failureReason}` : '')],
        'error',
      );
    };

    const useBinaryFastClose = isBinaryTcpOrderEnabled();
    const fastClosePromise = useBinaryFastClose
      ? api.positions.closePosition(id, partialVol, {
          account_login: closeLogin,
          intentAtMs,
        })
      : null;

    // MT5 behaviour: the row stays in the table and on the chart until the
    // backend confirms the close; a rejected close never hides the position.
    try {
      let closeResult: Awaited<ReturnType<typeof api.positions.closePosition>> | undefined;
      if (fastClosePromise) {
        closeResult = await fastClosePromise;
      } else if (partialVol !== undefined) {
        closeResult = await api.positions.closePosition(String(id), partialVol, { account_login: closeLogin });
      } else {
        closeResult = await api.positions.closePosition(String(id), { account_login: closeLogin });
      }
      if (!isCurrentCloseSession()) {
        return false;
      }
      const resultObj = closeResult && typeof closeResult === 'object' ? closeResult : undefined;
      const closedVol = Number(resultObj?.closed_volume ?? resultObj?.volume ?? partialVol ?? 0);
      const isPartialClosed = resultObj?.status === 'partial_closed'
        || (partialVol !== undefined && existingPosVolume > 0 && existingPosVolume - (closedVol > 0 ? closedVol : partialVol) > 1e-8);
      if (isPartialClosed && existingPosVolume > 0) {
        const appliedCloseVol = closedVol > 0 && closedVol < existingPosVolume ? closedVol : (partialVol ?? 0);
        const remainingVol = Math.max(0, Math.round((existingPosVolume - appliedCloseVol) * 1e8) / 1e8);
        if (remainingVol > 1e-8) {
          commitPartialPositionClose(id, remainingVol);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('rtx:force-refresh-positions'));
          }
          import('./utils/audio').then(m => m.playSystemSound('close-single')).catch(() => undefined);
          if (useBinaryFastClose) {
            scheduleIdlePostTradeSync(closeLogin, true);
          } else {
            postTradeRefresh.refreshPositions(closeLogin, { allowWsCommit: true });
            refreshHistoryAfterFill(closeLogin);
          }
          return true;
        }
      }
      // Backend confirmed: remove the row and convert into a tombstone so
      // a lagging position snapshot cannot restore the closed ticket.
      markLocalTradeMutation([id]);
      useAppStore.getState().setPositions(
        useAppStore.getState().positions.filter((position) => position.id !== id),
        { closedTickets: [id], removedTickets: [id] },
      );
      dispatchTradeOverlayCloseState([id], 'confirmed', { snapshots: closeSnapshots });
      import('./utils/audio').then(m => m.playSystemSound('close-single')).catch(() => undefined);
      const loginId = closeLogin;
      if (useBinaryFastClose) {
        scheduleIdlePostTradeSync(loginId, true);
      } else {
        postTradeRefresh.refreshPositions(loginId, { allowWsCommit: true });
        refreshHistoryAfterFill(loginId);
      }
      return true;
    } catch (err: unknown) {
      console.error('Failed to close position:', err);
      const sessionCurrent = isCurrentCloseSession();
      if (sessionCurrent) {
        // Already closed on the broker: refresh from backend and show a plain message.
        const staleMessage = handleStalePositionRefusal(err, id, {
          refresh: () => postTradeRefresh.refreshPositions(closeLogin, { allowWsCommit: true }),
          tr: translateUi,
        });
        if (staleMessage) {
          if (showFailureFeedback) publishOrderFeedback([feedbackValue(staleMessage)], 'error');
          return false;
        }
        publishSingleCloseFailure(formatOrderError(err));
        if (useBinaryFastClose) {
          scheduleIdlePostTradeSync(closeLogin, false);
        } else {
          postTradeRefresh.refreshPositions(closeLogin, { allowWsCommit: true });
        }
      }
      return false;
    } finally {
      closingTicketsRef.current.delete(closeTicketKey);
    }
  };

  // ── cTrader-style chart position actions (reverse / double / close) ──
  const chartPositionActionBusyRef = useRef<Set<string>>(new Set());

  const handleReversePosition = async (ticket: number) => {
    const position = (useAppStore.getState().positions as Position[])
      .find((candidate) => Number(candidate.id ?? (candidate as { ticket?: unknown }).ticket) === ticket);
    if (!position) return;
    const login = getLiveTradingLogin();
    if (!login) {
      publishOrderFeedback([feedbackLabel('No trading account is selected. Please sign in again.')]);
      return;
    }
    const operationContext = captureTradeOperationContext(login);
    if (!operationContext) return;
    const actionKey = createSessionScopedTicketKey(operationContext.sessionScope, ticket);
    if (chartPositionActionBusyRef.current.has(actionKey)) return;
    const intentAtMs = captureTradeOrderIntent();
    const isBuySide = String(position.side ?? '').trim().toUpperCase() === 'BUY';
    const reverseSide = isBuySide ? 'sell' : 'buy';
    const { symbol: positionSymbol, volume: positionVolume } = position;
    if (!isOneClickTradingAccepted()) {
      const confirmed = await useConfirmStore.getState().showConfirm(
        translateUi('Reverse Position'),
        `${translateUi('Reverse position')} #${ticket} (${positionSymbol} ${positionVolume} → ${reverseSide.toUpperCase()})?`,
        { confirmLabel: translateUi('Reverse'), danger: true },
      );
      if (!confirmed) return;
    }
    chartPositionActionBusyRef.current.add(actionKey);
    try {
      const closed = await handleClosePosition(ticket, { showFailureFeedback: false });
      if (!closed) {
        publishOrderFeedback([feedbackLabel('Close position'), feedbackValue(` #${ticket}: `), feedbackLabel('Failed'), feedbackValue(' · '), feedbackLabel(reverseSide === 'buy' ? 'Buy Market' : 'Sell Market'), feedbackValue(': '), feedbackLabel('cancelled')]);
        return;
      }
      await api.orders.placeMarketOrder({
        side: reverseSide,
        symbol: positionSymbol,
        volume: positionVolume,
        login,
      }, { intentAtMs });
      import('./utils/audio').then((m) => m.playSystemSound(reverseSide === 'sell' ? 'sell' : 'buy')).catch(() => undefined);
      refreshHistoryAfterFill(login);
      if (!isTradeOperationContextCurrent(operationContext)) return;
      publishOrderFeedback(
        [feedbackLabel('Position closed'), feedbackValue(` #${ticket} → `), feedbackLabel(reverseSide.toUpperCase()), feedbackValue(` ${positionVolume} ${positionSymbol}`)],
        'success',
      );
      postTradeRefresh.refreshPositions(login, { allowWsCommit: true });
      postTradeRefresh.refreshOrdersAndHistory(login).catch(err => console.error('[Trade] Failed to refresh orders/history after chart position action:', err));
      window.dispatchEvent(new Event('rtx:force-refresh-positions'));
    } catch (err) {
      console.error('[Chart] Reverse position failed:', err);
      publishOrderFeedback([feedbackLabel('Close position'), feedbackValue(` #${ticket}: `), feedbackLabel('Completed'), feedbackValue(' · '), feedbackLabel(reverseSide === 'buy' ? 'Buy Market' : 'Sell Market'), feedbackValue(': '), feedbackLabel('Order failed'), feedbackValue(` — ${formatOrderError(err)}`)]);
      postTradeRefresh.refreshPositions(login, { allowWsCommit: true });
      postTradeRefresh.refreshOrdersAndHistory(login).catch(err => console.error('[Trade] Failed to refresh orders/history after chart position action:', err));
      window.dispatchEvent(new Event('rtx:force-refresh-positions'));
    } finally {
      chartPositionActionBusyRef.current.delete(actionKey);
    }
  };

  const handleDoublePosition = async (ticket: number) => {
    const position = (useAppStore.getState().positions as Position[])
      .find((candidate) => Number(candidate.id ?? (candidate as { ticket?: unknown }).ticket) === ticket);
    if (!position) return;
    const login = getLiveTradingLogin();
    if (!login) {
      publishOrderFeedback([feedbackLabel('No trading account is selected. Please sign in again.')]);
      return;
    }
    const operationContext = captureTradeOperationContext(login);
    if (!operationContext) return;
    const actionKey = createSessionScopedTicketKey(operationContext.sessionScope, ticket);
    if (chartPositionActionBusyRef.current.has(actionKey)) return;
    const intentAtMs = captureTradeOrderIntent();
    chartPositionActionBusyRef.current.add(actionKey);
    try {
      const doubleSide = String(position.side ?? '').trim().toUpperCase() === 'SELL' ? 'sell' : 'buy';
      await api.orders.placeMarketOrder({
        side: doubleSide,
        symbol: position.symbol,
        volume: position.volume,
        login,
      }, { intentAtMs });
      import('./utils/audio').then((m) => m.playSystemSound(doubleSide)).catch(() => undefined);
      // Adding volume only opens: closed history is unchanged.
      refreshHistoryAfterFill(login, undefined, { skipHistory: true });
      if (!isTradeOperationContextCurrent(operationContext)) return;
      publishOrderFeedback(
        [feedbackValue(`#${ticket} `), feedbackLabel(position.side), feedbackValue(` +${position.volume} ${position.symbol}`)],
        'success',
      );
      postTradeRefresh.refreshPositions(login, { allowWsCommit: true });
      postTradeRefresh.refreshOrdersAndHistory(login, { skipHistory: true }).catch(err => console.error('[Trade] Failed to refresh orders/history after chart position action:', err));
      window.dispatchEvent(new Event('rtx:force-refresh-positions'));
    } catch (err) {
      console.error('[Chart] Double position failed:', err);
      publishOrderFeedback(formatOrderError(err));
    } finally {
      chartPositionActionBusyRef.current.delete(actionKey);
    }
  };

  const chartPositionActionHandlerRef = useRef<(detail: ChartPositionActionDetail) => void>(() => { });
  useLayoutEffect(() => {
    chartPositionActionHandlerRef.current = (detail) => {
      const ticket = Number(detail?.ticket);
      if (!Number.isFinite(ticket) || ticket <= 0) return;
      if (detail.action === 'close') {
        if (!isOneClickTradingAccepted()) {
          const matchedPos = (useAppStore.getState().positions as Position[])
            .find((candidate) => Number(candidate.id ?? (candidate as { ticket?: unknown }).ticket) === ticket);
          const closeSymbol = String(detail.symbol || matchedPos?.symbol || '').trim();
          const sessionScope = getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
          if (closeSymbol && sessionScope) {
            dispatchChartPositionModify({
              ticket,
              symbol: closeSymbol,
              sessionScope,
              kind: 'position',
              mode: 'close',
            });
            return;
          }
        }
        void handleClosePosition(ticket);
      } else if (detail.action === 'reverse') {
        void handleReversePosition(ticket);
      } else if (detail.action === 'double') {
        void handleDoublePosition(ticket);
      }
    };
  });

  useEffect(() => {
    const handleChartPositionAction = (event: Event) => {
      chartPositionActionHandlerRef.current((event as CustomEvent<ChartPositionActionDetail>).detail);
    };
    window.addEventListener(CHART_POSITION_ACTION_EVENT, handleChartPositionAction);
    return () => window.removeEventListener(CHART_POSITION_ACTION_EVENT, handleChartPositionAction);
  }, []);

  // Pending-cancel core WITHOUT any confirmation dialog. Bulk callers confirm
  // once up front and then run this sequentially per ticket; each call sends
  // its own Idempotency-Key (see tradingApi.cancelOrder) and throws on
  // failure so the caller can surface the error instead of swallowing it.
  // Rows are only replaced from the backend refresh below — never removed
  // optimistically — so they stay until the backend confirms the cancel.
  const cancelPendingOrderWithoutConfirm = async (orderId: string) => {
    const intentAtMs = captureTradeOrderIntent();
    const loginId = getLiveTradingLogin();
    if (!loginId) throw new Error('No trading account is selected. Please sign in again.');

    await api.orders.cancelOrder(orderId, { intentAtMs });
    if (!isAuthenticatedRef.current || getLiveTradingLogin() !== loginId) return;

    if (isBinaryTcpOrderEnabled()) {
      const numericTicket = Number.parseInt(String(orderId), 10);
      type PendingOrderRecord = { id?: unknown; ticket?: unknown };
      const isDifferentOrder = (o: unknown): boolean => {
        const record = o as PendingOrderRecord | null | undefined;
        return Number(record?.ticket ?? record?.id) !== numericTicket && String(record?.id ?? '') !== String(orderId);
      };
      setOrders((prev) => prev.filter(isDifferentOrder));
      const store = useAppStore.getState();
      store.setOrders((store.orders || []).filter(isDifferentOrder));
      scheduleIdlePostTradeSync(loginId, true);
      return;
    }

    // Cancelling a pending order does not change closed history.
    refreshHistoryAfterFill(loginId, undefined, { skipHistory: true });
    const ordersPayload = await api.orders.getPendingOrders(loginId).catch(() => null);
    if (!isAuthenticatedRef.current || getLiveTradingLogin() !== loginId || ordersPayload === null) return;

    setOrders(ordersPayload);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pinned verbatim by App.bulkCancelPending.contract.test.ts
    useAppStore.getState().setOrders(ordersPayload as any);
  };

  const handleCancelOrder = async (orderId: string, options?: { skipConfirm?: boolean }) => {
    if (!options?.skipConfirm) {
      if (!(await useConfirmStore.getState().showConfirm(translateUi('Cancel'), `${translateUi('pending order')} #${orderId}?`))) return;
    }
    try {
      await cancelPendingOrderWithoutConfirm(orderId);
    } catch (err) {
      console.error('Failed to cancel order:', err);
      publishOrderFeedback(
        [feedbackLabel('Cancel pending order'), feedbackValue(` #${orderId}: `), feedbackLabel('Failed'), feedbackValue(` — ${formatOrderError(err)}`)],
        'error',
      );
      throw err;
    }
  };

  // Bulk pending cancel: ONE confirm up front for the whole set, then cancel
  // sequentially WITHOUT per-item confirms. Failures are surfaced in the
  // feedback toast and rethrown (never swallowed); rows are refreshed from
  // the backend afterwards so they reflect backend truth. Partial failures
  // continue through every ticket and report done X/Y · failed Z (SUI-T5).
  const handleCancelPendingBulkOrders = async (orderIds: Array<string | number>) => {
    const tickets = orderIds.map((ticket) => String(ticket)).filter((ticket) => ticket.length > 0);
    if (tickets.length === 0) return;
    if (!(await useConfirmStore.getState().showConfirm(
      translateUi('Cancel'),
      `${translateUi('Cancel all pending orders?')} (${tickets.length})`,
    ))) return;
    const loginId = getLiveTradingLogin();
    let done = 0;
    let firstReason: unknown = null;
    for (const ticket of tickets) {
      try {
        await cancelPendingOrderWithoutConfirm(ticket);
        done += 1;
      } catch (err) {
        console.error(`Failed to cancel pending order #${ticket}:`, err);
        if (firstReason === null) firstReason = err;
      }
    }
    if (loginId) {
      const ordersPayload = await api.orders.getPendingOrders(loginId).catch(() => null);
      if (ordersPayload !== null && isAuthenticatedRef.current && getLiveTradingLogin() === loginId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pinned verbatim by App.bulkCancelPending.contract.test.ts
        useAppStore.getState().setOrders(ordersPayload as any);
      }
    }
    if (firstReason !== null) {
      const summary = `done ${done}/${tickets.length} · failed ${tickets.length - done} — ${formatOrderError(firstReason)}`;
      console.error('Failed to cancel pending orders:', summary);
      publishOrderFeedback(
        [feedbackLabel('Cancel pending orders'), feedbackValue(': '), feedbackLabel('Failed'), feedbackValue(` — ${summary}`)],
        'error',
      );
      throw new Error(summary);
    }
  };

  const handleModifyPosition = async (id: number, sl: number, tp: number) => {
    if (isReadOnlyAccountSession()) {
      publishOrderFeedback([feedbackLabel('Read-only investor session — trading is disabled')], 'warning');
      return;
    }
    const intentAtMs = captureTradeOrderIntent();
    const position = (useAppStore.getState().positions as Position[])
      .find((candidate) => candidate.id === id)
      ?? positions.find((candidate) => candidate.id === id);
    // Intentional no-op (SUI-T6): an already-gone or ineligible row has
    // nothing to send — no toast, since there was no failure to report.
    if (!position || !getAllowedSymbol(position.symbol)) return;

    try {
      const updated = await api.positions.modifyPosition(id, sl, tp, { intentAtMs });
      const updatedProtection = updated as (typeof updated & { sl?: unknown; tp?: unknown }) | null | undefined;
      const nextSl = Number.isFinite(Number(updatedProtection?.sl)) ? Number(updatedProtection?.sl) : sl;
      const nextTp = Number.isFinite(Number(updatedProtection?.tp)) ? Number(updatedProtection?.tp) : tp;
      const store = useAppStore.getState();
      store.setPositions(
        store.positions.map((candidate) => (
          candidate.id === id
            ? {
                ...candidate,
                sl: nextSl,
                tp: nextTp,
                price_sl: nextSl,
                price_tp: nextTp,
              }
            : candidate
        )),
      );
      const loginId = getLiveTradingLogin();
      if (isBinaryTcpOrderEnabled()) {
        if (loginId) scheduleIdlePostTradeSync(loginId, false);
      } else {
        // Refresh positions so chart draws the new SL/TP lines
        postTradeRefresh.refreshPositions(loginId || undefined);
      }
    } catch (err: unknown) {
      console.error('Failed to modify position:', err);
      // Already closed on the broker (SL/TP/stop-out or a close elsewhere): one
      // refresh and a plain message, never the raw refusal code.
      const staleMessage = handleStalePositionRefusal(err, id, {
        refresh: () => postTradeRefresh.refreshPositions(getLiveTradingLogin() || undefined, { allowWsCommit: true }),
        tr: translateUi,
      });
      if (staleMessage) {
        publishOrderFeedback([feedbackValue(staleMessage)], 'error');
        return;
      }
      // Name the offending level against the live quote when the server
      // refused the geometry (never a bare "Failed").
      // Only a fresh quote may name a local price; with none, the server text alone (MED-2).
      const refusalQuote = readTradeValidationQuote(position.symbol);
      // Broker spec digits only (loaded catalog first, then the position
      // row); never guessed from the symbol name. Unknown precision falls
      // back to side-only naming.
      const refusalDigits = readRegisteredSymbolPriceSpec(position.symbol).digits
        ?? readKnownPriceDigits((position as { digits?: unknown })?.digits);
      const refusal = describeProtectionRefusal(err, {
        side: String(position.side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        sl,
        tp,
        bid: refusalQuote?.bid ?? 0,
        ask: refusalQuote?.ask ?? 0,
        digits: refusalDigits,
      });
      publishOrderFeedback(
        [feedbackLabel('Modify position'), feedbackValue(` #${id}: `), feedbackLabel('Failed'), feedbackValue(` — ${refusal ?? formatOrderError(err)}`)],
        'error',
      );
      postTradeRefresh.refreshPositions(getLiveTradingLogin() || undefined, { allowWsCommit: true });
    }
  };

  const handleCloseBulk = async (type: 'ALL' | 'WINNERS' | 'LOSERS', symbol?: string) => {
    const accId = getLiveTradingLogin();
    if (!accId) return;
    const closeMarkerScope = getPositionCloseScope();
    const closeSessionScope = getCommittedBrokerAccountSessionScopeKey(
      getCommittedBrokerAccountSessionScope(),
    );
    if (bulkCloseInFlightScopesRef.current.has(closeSessionScope)) return;

    const localCandidates = normalizePositions(useAppStore.getState().positions).filter((position) => {
      if (!(position.id > 0)) return false;
      if (symbol && position.symbol !== symbol) return false;
      if (type === 'ALL') return true;
      const profit = backendCloseProfit(position);
      if (profit === null) return false;
      return type === 'WINNERS' ? profit > 0 : profit < 0;
    });
    if (localCandidates.length === 0) return;

    bulkCloseInFlightScopesRef.current.add(closeSessionScope);

    const claimedBulkTicketIds: number[] = [];
    const closeSnapshotsByTicket = new Map<number, TradeOverlayCloseSnapshotPayload[]>();
    try {
      // Fail-closed bulk-close gate: every bulk-close entry (dock buttons,
      // row menu, DOM) funnels through this handler, so the shared
      // BulkCloseConfirmDialog runs here before any order is sent.
      // Dismissal, dialog cancellation, or a broker/account session change
      // aborts with zero side effects — no orders, no store mutations.
      const bulkPreviewPositions = localCandidates.map((position) => ({
        id: position.id,
        symbol: position.symbol,
        side: position.side,
        volume: position.volume,
        openPrice: position.openPrice,
        pnl: backendCloseProfit(position) ?? 0,
      }));
      const bulkPreviewPnL = bulkPreviewPositions.reduce((total, preview) => total + preview.pnl, 0);
      const bulkCloseConfirmed = await confirmBulkCloseForSession({
        sessionScope: closeSessionScope,
        getCurrentSessionScope: () => getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope()),
        subscribeToSessionChange: (listener) => onCommittedBrokerAccountSessionScopeChange(() => listener()),
        showConfirmation: () => useBulkCloseConfirmStore.getState().showBulkCloseConfirm({
          type,
          symbol,
          positions: bulkPreviewPositions,
          combinedPnL: bulkPreviewPnL,
        }),
        cancelConfirmation: () => useBulkCloseConfirmStore.getState().closeBulkCloseConfirm(),
      });
      if (!bulkCloseConfirmed) return;

      const getCurrentCloseSessionKey = () => {
        if (!isAuthenticatedRef.current || getLiveTradingLogin() !== accId
          || getPositionCloseScope() !== closeMarkerScope) return null;
        return getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
      };

      if (isBinaryTcpOrderEnabled()) {
        if (getCurrentCloseSessionKey() !== closeSessionScope) return;
        const intentAtMs = captureTradeOrderIntent();
        const candidateIds = localCandidates
          .map((p) => Number(p.id))
          .filter((id) => Number.isFinite(id) && id > 0);
        if (candidateIds.length === 0) return;

        const snapshots = buildTradeOverlayCloseSnapshots(localCandidates);
        candidateIds.forEach((ticketId) => {
          const ticketKey = createSessionScopedTicketKey(closeSessionScope, ticketId);
          closingTicketsRef.current.add(ticketKey);
          claimedBulkTicketIds.push(ticketId);
        });
        markLocalTradeMutation(candidateIds);
        dispatchTradeOverlayCloseState(candidateIds, 'pending', { snapshots });

        try {
          const result = await api.positions.closeBulk(accId, type, symbol, {
            intentAtMs,
            expectedCount: candidateIds.length,
          });
          if (getCurrentCloseSessionKey() !== closeSessionScope) {
            clearOptimisticClosedTickets(candidateIds, closeMarkerScope);
            return;
          }
          const confirmedIds = result.closedTickets ?? (result.partial ? [] : candidateIds);
          const confirmedSet = new Set(confirmedIds);
          const unclosedIds = candidateIds.filter((id) => !confirmedSet.has(id));

          if (confirmedIds.length > 0) {
            const confirmedSnapshots = buildTradeOverlayCloseSnapshots(
              localCandidates.filter((p) => confirmedSet.has(Number(p.id))),
            );
            useAppStore.getState().setPositions(
              useAppStore.getState().positions.filter((position) => !confirmedSet.has(position.id)),
              { removedTickets: confirmedIds, closedTickets: confirmedIds },
            );
            dispatchTradeOverlayCloseState(confirmedIds, 'confirmed', { snapshots: confirmedSnapshots });
          }

          if (unclosedIds.length > 0) {
            clearOptimisticClosedTickets(unclosedIds, closeMarkerScope);
            dispatchTradeOverlayCloseState(unclosedIds, 'failed');
          }

          if (result.closed > 0) {
            const bulkCloseSound = type === 'WINNERS'
              ? 'close-profit'
              : type === 'LOSERS'
                ? 'close-loss'
                : 'close-all';
            import('./utils/audio').then((m) => m.playSystemSound(bulkCloseSound)).catch(() => undefined);
          }

          if (result.partial || (result.failedMembers?.length ?? 0) > 0 || unclosedIds.length > 0) {
            const firstFailure = result.failedMembers?.[0];
            const failureDetail = firstFailure
              ? ` (#${firstFailure.position_ticket}${firstFailure.symbol ? ` ${firstFailure.symbol}` : ''}${firstFailure.error_code ? ` ${firstFailure.error_code}` : firstFailure.message ? ` ${firstFailure.message}` : ''})`
              : '';
            const totalCount = result.total ?? candidateIds.length;
            const failCount = result.failedMembers?.length ?? unclosedIds.length;
            publishOrderFeedback(
              [
                feedbackLabel('Positions'),
                feedbackValue(': '),
                feedbackLabel('closed'),
                feedbackValue(` ${result.closed}/${totalCount}`),
                ...(failCount > 0 ? [feedbackValue(' · '), feedbackLabel('Failed'), feedbackValue(`: ${failCount}${failureDetail}`)] : []),
              ],
              'error',
            );
            postTradeRefresh.refreshPositions(accId, { allowWsCommit: true });
            scheduleIdlePostTradeSync(accId, result.closed > 0);
          } else {
            scheduleIdlePostTradeSync(accId, true);
          }
        } catch (err) {
          clearOptimisticClosedTickets(candidateIds, closeMarkerScope);
          dispatchTradeOverlayCloseState(candidateIds, 'failed');
          console.error('Bulk close failed:', err);
          publishOrderFeedback(formatOrderError(err), 'error');
          scheduleIdlePostTradeSync(accId, false);
        }
        return;
      }

      const selectMatchingCandidates = (openPositions: readonly Position[]) => openPositions.filter((position) => {
        if (!(position.id > 0)) return false;
        if (symbol && position.symbol !== symbol) return false;
        if (type === 'ALL') return true;
        const profit = backendCloseProfit(position);
        if (profit === null) return false;
        return type === 'WINNERS' ? profit > 0 : profit < 0;
      });

      const closeResult = await closePositionsLocalFirst({
        sessionKey: closeSessionScope,
        getCurrentSessionKey: getCurrentCloseSessionKey,
        localCandidates,
        loadAuthoritativeCandidates: async () => selectMatchingCandidates(normalizePositions(await tradingV2Api
          .getPositions(accId, { limit: 500, offset: 0 })
          .catch<unknown>(() => api.positions.getPositions(accId)))),
        closePosition: (ticketId) => api.positions.closePosition(String(ticketId), { account_login: accId }),
        tryClaimTicket: (ticketId) => {
          const ticketKey = createSessionScopedTicketKey(closeSessionScope, ticketId);
          if (closingTicketsRef.current.has(ticketKey)) return false;
          closingTicketsRef.current.add(ticketKey);
          claimedBulkTicketIds.push(ticketId);
          return true;
        },
        // MT5 behaviour: every row stays visible while its close is in flight...
        onCandidatesStarted: (candidates) => {
          if (getCurrentCloseSessionKey() !== closeSessionScope) return;
          candidates.forEach((position) => {
            closeSnapshotsByTicket.set(position.id, buildTradeOverlayCloseSnapshots([position]));
          });
        },
        // ...and leaves the table and chart only once the backend confirms it.
        onTicketConfirmed: (ticketId) => {
          if (getCurrentCloseSessionKey() !== closeSessionScope) return;
          markLocalTradeMutation([ticketId]);
          useAppStore.getState().setPositions(
            useAppStore.getState().positions.filter((position) => position.id !== ticketId),
            { closedTickets: [ticketId], removedTickets: [ticketId] },
          );
          dispatchTradeOverlayCloseState([ticketId], 'confirmed', {
            snapshots: closeSnapshotsByTicket.get(ticketId),
          });
        },
      });

      if (!closeResult.sessionCurrent) return;

      if (closeResult.attemptedTicketIds.length === 0) {
        if (closeResult.authoritativeSnapshotError) throw closeResult.authoritativeSnapshotError;
        publishOrderFeedback(
          closeResult.skippedTicketIds.length > 0
            ? [feedbackLabel('Close positions'), feedbackValue(': '), feedbackLabel('Closing positions')]
            : [feedbackLabel('Close positions'), feedbackValue(': '), feedbackLabel('No matches found')],
        );
        postTradeRefresh.refreshPositions(accId, { allowWsCommit: true });
        return;
      }

      const { confirmedTicketIds, failedTicketIds, failedReasons } = closeResult;
      if (confirmedTicketIds.length > 0) {
        const bulkCloseSound = type === 'WINNERS'
          ? 'close-profit'
          : type === 'LOSERS'
            ? 'close-loss'
            : 'close-all';
        import('./utils/audio').then((m) => m.playSystemSound(bulkCloseSound)).catch(() => undefined);
      }

      if (failedTicketIds.length > 0) {
        // Failed tickets were never hidden on the frontend, so they stay open.
        // A ticket the broker no longer holds open is gone: plain message, one refresh follows below.
        let goneMessage: string | null = null;
        failedTicketIds.forEach((ticketId, index) => {
          const message = handleStalePositionRefusal(failedReasons[index], ticketId, { refresh: () => undefined, tr: translateUi });
          if (message === null) return;
          if (goneMessage === null) goneMessage = message;
        });
        const failureMessage = goneMessage ?? formatOrderError(failedReasons[0]);
        console.error(`Bulk close failed for ${failedTicketIds.length} position(s):`, failedReasons[0]);
        publishOrderFeedback(
          [feedbackLabel('Positions'), feedbackValue(': '), feedbackLabel('closed'), feedbackValue(` ${confirmedTicketIds.length}/${closeResult.attemptedTicketIds.length} · `), feedbackLabel('Failed'), feedbackValue(`: ${failedTicketIds.length} — ${failureMessage}`)],
          'error',
        );
      }
      if (closeResult.authoritativeSnapshotError) {
        console.warn('[Trade] Closed visible positions, but authoritative discovery failed:', closeResult.authoritativeSnapshotError);
      }
      postTradeRefresh.refreshPositions(accId, { allowWsCommit: true });
      refreshHistoryAfterFill(accId);
    } catch (err) {
      console.error('Bulk close failed:', err);
      publishOrderFeedback(formatOrderError(err));
      postTradeRefresh.refreshPositions(getLiveTradingLogin() || undefined, { allowWsCommit: true });
    } finally {
      claimedBulkTicketIds.forEach((ticket) => closingTicketsRef.current.delete(
        createSessionScopedTicketKey(closeSessionScope, ticket),
      ));
      bulkCloseInFlightScopesRef.current.delete(closeSessionScope);
    }
  };

  // Connect to WebSocket using centralized hook with auto-reconnection
  const {
    isConnected,
    connectionState,
    reconnect,
    subscribe
  } = useWebSocket({
    url: WS_ENDPOINTS.general,
    autoConnect: isAuthenticated,
  });
  // T12: FULL reconnect for every caller (toolbar + Network Rescan). Each
  // transport reuses its own existing reconnect/refresh entry point.
  const reloadMarketSnapshot = activeMarketSnapshot.reload;
  const refreshDesktopConnection = useCallback(() => {
    refreshAllConnections({
      reconnectTradeStream: reconnect,
      reloadMarketSnapshot,
    });
  }, [reconnect, reloadMarketSnapshot]);
  const previousTradeConnectionStateRef = useRef(connectionState);

  useEffect(() => {
    const previousState = previousTradeConnectionStateRef.current;
    previousTradeConnectionStateRef.current = connectionState;
    if (previousState !== 'connected' && connectionState === 'connected') {
      window.dispatchEvent(new Event('rtx:trade-stream-recovered'));
    }
  }, [connectionState]);

  useAccountSnapshotRuntime({
    isAuthenticated,
    accountId,
    accountIdRef,
    isAuthenticatedRef,
    activeAccountDataRef,
    optimisticClosedTicketsRef,
    serverClosedTicketsRef,
    positionsStreamVersionRef,
    beginTradeRestRead,
    isStaleTradeRestRead,
    reconcileOptimisticClosedPositions,
    refreshOrdersAndHistory,
    refreshPositions,
    setInitialTradeSnapshotSettledFor,
  });


  // NOTE: positions are now written directly to useAppStore in the polling above.
  // No sync useEffect needed — removed to prevent double-write cascade.


  // PERFORMANCE FIX: Removed tick buffer for immediate updates (MT5 parity - <5ms latency)
  // const tickBuffer = useRef<Record<string, Tick>>({});



  // Network Rescan (StatusBar) performs the same FULL reconnect as the toolbar.
  useEffect(() => {
    reconnectCallbackRef.current = refreshDesktopConnection;
  }, [refreshDesktopConnection]);

  // Log connection state changes
  useEffect(() => {
    console.log(`[App] WebSocket connection state: ${connectionState}, isConnected: ${isConnected}`);
  }, [connectionState, isConnected]);

  // Keep only the selected chart's singular v2 channels here. Market Watch owns
  // visible-row quote demand through QuoteSocketManager batch subscriptions.
  useEffect(() => {
    console.log(`[WS Subscription Effect] isAuthenticated=${isAuthenticated}, isConnected=${isConnected}`);
    if (!isAuthenticated || !isConnected) {
      console.log('[WS Subscription Effect] Skipping - not authenticated or not connected');
      return;
    }

    const unsubscribers: Array<() => void> = [];

    // FIX: The rendered/active chart is the subscription authority. The
    // persisted Market Watch selection can legitimately differ after workspace
    // restore, and subscribing that stale value leaves the visible chart on a
    // different symbol from the authenticated market socket.
    const activeChartTarget = getActiveChartCommandTarget(selectedSymbol, timeframe);
    const selected = normalizeSymbolName(activeChartTarget.symbol);
    const selectedTimeframe = activeChartTarget.timeframe || timeframe;
    if (!selected || !chartEligibleSymbolsKey.split(',').includes(selected)) return;

    console.log(`[WS] Syncing selected chart subscriptions for ${selected}`);

    try {
      unsubscribers.push(subscribe(`ticks.${selected}`, () => undefined));
      useMarketDataStore.getState().subscribeSymbol(selected);
      unsubscribers.push(subscribe(`candles.${selected}.${toV2Timeframe(selectedTimeframe)}`, () => undefined));
      unsubscribers.push(subscribe(`depth.${selected}`, () => undefined));

      console.log(`[WS] <<< selected chart v2 subscriptions active for ${selected}`);
    } catch (e) {
      console.error("[WS] Failed to subscribe to v2 market channels:", e);
    }

    return () => {
      unsubscribers.forEach(unsubscribe => unsubscribe());
    };
  }, [
    isAuthenticated,
    isConnected,
    subscribe,
    selectedSymbol,
    timeframe,
    chartEligibleSymbolsKey,
  ]);

  useEffect(() => {
    const loginId = parsePositiveInt(accountId);
    if (!isAuthenticated || !isConnected || !loginId) return;

    const channels = [
      `account.${loginId}`,
      `metrics.${loginId}`,
      `positions.${loginId}`,
      `orders.${loginId}`,
      `deals.${loginId}`,
      `state.${loginId}`,
    ];

    console.log('[WS] Subscribing to account v2 channels:', channels.join(', '));
    const unsubscribers = channels.map(channel => subscribe(channel, () => undefined));
    return () => unsubscribers.forEach(unsubscribe => unsubscribe());
  }, [accountId, isAuthenticated, isConnected, subscribe]);

  const isTradeSessionActive = useCallback(() => isAuthenticatedRef.current, []);
  const incrementPositionsStreamVersion = useCallback(() => {
    positionsStreamVersionRef.current += 1;
  }, []);
  const hasServerClosedTicket = useCallback(
    (ticket: number) => serverClosedTicketsRef.current.has(ticket),
    [],
  );

  const reloadMarketInstruments = marketInstrumentsSnapshot.reload;
  const reloadActiveMarketSnapshot = activeMarketSnapshot.reload;
  const reloadMarketSymbols = useCallback(() => {
    void reloadMarketInstruments();
    void reloadActiveMarketSnapshot();
  }, [reloadMarketInstruments, reloadActiveMarketSnapshot]);

  useTradeStreamRuntime({
    isAuthenticated,
    subscribe,
    isSessionActive: isTradeSessionActive,
    getAcceptedChannelLogin,
    getLiveTradingLogin,
    incrementPositionsStreamVersion,
    hasServerClosedTicket,
    markServerClosedTickets,
    markTradeWsMessage,
    reconcileOptimisticClosedPositions,
    refreshOrdersAndHistory: postTradeRefresh.refreshOrdersAndHistory,
    reloadMarketSymbols,
  });
  useServerPriceAlertMonitor();
  const {
    placeOrder,
    handleDepthOrder,
    handleOrderPanelSubmit,
  } = useOrderExecution({
    selectedMarketStatus,
    selectedSymbol,
    volume,
    setVolume,
    domSymbol,
    orderPanelSymbol,
    getAllowedSymbol,
    getLiveTradingLogin,
    captureTradeOperationContext,
    isTradeOperationContextCurrent,
    refreshPositions: postTradeRefresh.refreshPositions,
    refreshOrdersAndHistory: postTradeRefresh.refreshOrdersAndHistory,
  });


  // useMarketInstruments owns the authenticated catalog request. Reuse that
  // result for selection and trading so App does not issue a second identical
  // /instruments request during the login-to-terminal critical path.
  useEffect(() => {
    if (!isAuthenticated || !accountId) {
      didApplyLiveChartPreferenceRef.current = false;
      return;
    }
    if (!marketInstrumentsSnapshot.authorizationSettled || allowedSymbolNames.length === 0) return;

    // eslint-disable-next-line react-hooks/set-state-in-effect -- reconciles selectedSymbol to an authorized account symbol once account catalog settles
    setSelectedSymbol((previous) => {
      const savedRaw = readPersistedSelectedSymbol();
      const saved = resolveAuthorizedChartSymbol(savedRaw, chartEligibleSymbolNames)
        || resolveAuthorizedChartSymbol(savedRaw, allowedSymbolNames);
      const current = resolveAuthorizedChartSymbol(previous, chartEligibleSymbolNames)
        || resolveAuthorizedChartSymbol(previous, allowedSymbolNames);
      if (saved && (!current || current === normalizeSymbolName(DEFAULT_CHART_SYMBOL))) {
        return saved;
      }
      return current
        || saved
        || resolveAuthorizedChartSymbol(DEFAULT_CHART_SYMBOL, chartEligibleSymbolNames)
        || resolveAuthorizedChartSymbol(DEFAULT_CHART_SYMBOL, allowedSymbolNames)
        || preferredChartCandidateSymbolNames[0]
        || chartEligibleSymbolNames[0]
        || allowedSymbolNames[0]
        || '';
    });
  }, [
    accountId,
    allowedSymbolNames,
    chartEligibleSymbolNames,
    isAuthenticated,
    marketInstrumentsSnapshot.authorizationSettled,
    preferredChartCandidateSymbolNames,
  ]);

  const chartSelectionReconciliationKey = useMemo(() => buildChartSelectionReconciliationKey({
    sessionKey: accountId,
    selectedSymbol,
    authorizedSymbols: chartEligibleSymbolNames,
    layout: dockLayout,
  }), [accountId, chartEligibleSymbolNames, dockLayout, selectedSymbol]);

  useEffect(() => {
    if (!hasLoadedChartSymbols) return;

    const rawLiveSymbols = activeMarketSymbolsCurrent
      ? (accountSymbolUniverseActive
        ? activeMarketSymbols.filter((symbol) => chartEligibleSymbolSet.has(normalizeSymbolName(symbol)))
        : activeMarketSymbols)
      : [];
    const liveSymbolSet = new Set(getAllowedSymbolNames(rawLiveSymbols));
    const liveSymbols = rawLiveSymbols.length > 0
      ? getAllowedSymbolNames([
        ...defaultMarketWatchSymbolNames.filter((symbol) => liveSymbolSet.has(symbol)),
        ...rawLiveSymbols,
      ])
      : [];
    const applyLivePreference = activeMarketSymbolsCurrent && !didApplyLiveChartPreferenceRef.current;
    const fallbackSymbol = pickPreferredChartSymbol(
      preferredChartCandidateSymbolNames,
      liveSymbols,
      selectedSymbol,
      // Keep the startup or restored chart even when another symbol's feed
      // arrives first. Opening this chart creates its own feed demand.
      false,
    ) || getChartEligibleSymbol(selectedSymbol) || preferredChartCandidateSymbolNames[0] || chartEligibleSymbolNames[0] || '';

    if (applyLivePreference) {
      didApplyLiveChartPreferenceRef.current = true;
      setHasAppliedLiveChartPreference(true);
    }

    const normalizedCurrentSymbol = normalizeSymbolName(selectedSymbol);
    const canApplyFallbackSelection = !normalizedCurrentSymbol
      || isChartCatalogAuthoritative
      || chartEligibleSymbolSet.has(normalizedCurrentSymbol);
    if (fallbackSymbol && fallbackSymbol !== normalizedCurrentSymbol && canApplyFallbackSelection) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- aligns selectedSymbol to reconciled chart fallback symbol once catalog/feed settles
      setSelectedSymbol(fallbackSymbol);
    }
    if (!fallbackSymbol) return;

    const store = useDockLayoutStore.getState();
    const layout = store.layout;
    // Feed status may arrive with only one live instrument before the broker
    // catalog. It can render a preview, but cannot invalidate saved symbols.
    const updates = getChartPanelSymbolUpdates(
      layout,
      getChartEligibleSymbol,
      fallbackSymbol,
      timeframe,
      isChartCatalogAuthoritative,
    );

    updates.forEach(update => {
      store.updatePanelProps(update.id, {
        props: update.props,
        title: update.title,
        ...(update.chartSymbolTabs ? { chartSymbolTabs: update.chartSymbolTabs } : {}),
      });
    });

    const preferenceSettled = hasAppliedLiveChartPreference || applyLivePreference;
    if (
      isAuthenticated
      && accountId
      && restoredLayoutAccountId === accountId
      && hasLoadedSymbols
      && preferenceSettled
    ) {
      setCommittedChartSelectionKey(buildChartSelectionReconciliationKey({
        sessionKey: accountId,
        selectedSymbol: fallbackSymbol,
        authorizedSymbols: chartEligibleSymbolNames,
        layout: useDockLayoutStore.getState().layout,
      }));
    }
  }, [
    accountId,
    accountSymbolUniverseActive,
    activeMarketSymbols,
    activeMarketSymbolsCurrent,
    chartSelectionReconciliationKey,
    chartEligibleSymbolNames,
    chartEligibleSymbolSet,
    defaultMarketWatchSymbolNames,
    getChartEligibleSymbol,
    hasAppliedLiveChartPreference,
    hasLoadedChartSymbols,
    hasLoadedSymbols,
    isAuthenticated,
    isChartCatalogAuthoritative,
    preferredChartCandidateSymbolNames,
    restoredLayoutAccountId,
    selectedSymbol,
    timeframe,
  ]);

  const chartSelectionReadiness = useMemo(() => getChartSelectionReadinessSnapshot({
    authenticated: isAuthenticated,
    layoutRestored: Boolean(accountId) && restoredLayoutAccountId === accountId,
    catalogSettled: hasLoadedSymbols && !isLoadingSymbols,
    feedPreferenceSettled: activeMarketSymbolsSettled && hasAppliedLiveChartPreference,
    selectedSymbol,
    authorizedSymbols: preferredChartCandidateSymbolNames,
    layout: dockLayout,
    reconciliationKey: chartSelectionReconciliationKey,
    committedReconciliationKey: committedChartSelectionKey,
  }), [
    accountId,
    activeMarketSymbolsSettled,
    chartSelectionReconciliationKey,
    committedChartSelectionKey,
    dockLayout,
    hasAppliedLiveChartPreference,
    hasLoadedSymbols,
    isAuthenticated,
    isLoadingSymbols,
    preferredChartCandidateSymbolNames,
    restoredLayoutAccountId,
    selectedSymbol,
  ]);
  const desktopToolbarSymbol = chartSelectionReadiness.renderedChartSymbol || selectedSymbol;
  // FIX: A restored dock tab is the authoritative active-chart selection. Keep
  // global chart-bound commands and persistence aligned with what is visible.
  useEffect(() => {
    if (useDockLayoutStore.getState().layout !== dockLayout) return;
    const renderedChartSymbol = normalizeSymbolName(chartSelectionReadiness.renderedChartSymbol);
    if (!renderedChartSymbol || renderedChartSymbol === normalizeSymbolName(selectedSymbol)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keeps global selectedSymbol aligned with restored active dock chart tab
    setSelectedSymbol(renderedChartSymbol);
  }, [chartSelectionReadiness.renderedChartSymbol, dockLayout, selectedSymbol]);
  useEffect(() => subscribeActiveChartSource(() => {
    if (!hasBootedLayoutRef.current) return;
    if (isAuthenticated && (!accountId || restoredLayoutAccountId !== accountId)) return;
    const activePanelId = getPanelIdFromChartContextId(getActiveChartSourceId());
    if (!activePanelId) return;
    const activePanel = findChartPanelById(useDockLayoutStore.getState().layout, activePanelId);
    if (!activePanel) return;
    const panelTimeframe = normalizePersistedTimeframe(activePanel.props?.timeframe);
    if (panelTimeframe) commitSelectedTimeframe(panelTimeframe);
    const panelSymbol = getChartEligibleSymbol(activePanel.props?.symbol);
    if (panelSymbol) {
      writePersistedSelectedSymbol(panelSymbol);
      setSelectedSymbol(panelSymbol);
    }
  }), [accountId, commitSelectedTimeframe, getChartEligibleSymbol, isAuthenticated, restoredLayoutAccountId]);
  // FIX: During the one reconciliation render, never pair the visible chart
  // symbol with another symbol's cached market-status metadata.
  const desktopToolbarMarketStatus = normalizeSymbolName(selectedMarketStatus.symbol) === normalizeSymbolName(desktopToolbarSymbol)
    ? selectedMarketStatus
    : getCachedSymbolMarketStatus(desktopToolbarSymbol);
  const chartSelectionDiagnosticAttributes = getChartSelectionDiagnosticAttributes(chartSelectionReadiness);
  const chartRuntimeReady = (guestMode ? hasLoadedChartSymbols : shouldMountChartRuntime({
    authenticated: isAuthenticated,
    accountId,
    restoredLayoutAccountId,
    catalogSettled: hasLoadedChartSymbols,
    feedPreferenceSettled: activeMarketSymbolsSettled && hasAppliedLiveChartPreference,
  })) || guestChartLoginContinuity.preserveGuestLayout;
  useTerminalFeatureWarmup(chartRuntimeReady);
  // Stable actions let overlay opens skip the workspace render.
  const workspaceClosePosition = useCommittedCallback(handleClosePosition);
  const workspaceModifyPosition = useCommittedCallback(handleModifyPosition);
  const workspaceCancelOrder = useCommittedCallback((id: string | number) => handleCancelOrder(String(id)));
  const workspaceCancelBulkOrders = useCommittedCallback((tickets: Array<string | number>) => handleCancelPendingBulkOrders(tickets));
  const workspaceCancelOrderWithoutConfirm = useCommittedCallback((id: string | number) => cancelPendingOrderWithoutConfirm(String(id)));
  const workspaceCloseBulk = useCommittedCallback(handleCloseBulk);
  useEffect(() => {
    drawingSyncService.start();
    return () => {
      drawingSyncService.stop();
      terminateWorker();
    };
  }, []);

  const terminalBrokerInfo = useTerminalBrokerInfo(desktopToolbarSymbol);

  useEffect(() => {
    const server = brokerDisplayName(terminalBrokerInfo.serverName, terminalBrokerInfo.brokerName);
    const resolvedLogoUrl = getLogoUrl(terminalBrokerInfo.logoUrl, terminalBrokerInfo.logoBaseCandidates);
    const runtimeBrokerId = (() => {
      try {
        return String(getRuntimeBrokerConfiguration().brokerId || '').trim();
      } catch {
        return '';
      }
    })();
    const activeBrokerId = typeof window === 'undefined'
      ? runtimeBrokerId
      : String(window.localStorage.getItem('broker_id') || window.localStorage.getItem('rtx_broker_id') || runtimeBrokerId || '').trim();
    const effectiveChromeLogoUrl = resolvedLogoUrl
      || (activeBrokerId
        ? (buildBrokerDirectoryLogoUrl(activeBrokerId) || buildBrokerDirectoryLogoUrl(activeBrokerId, getBackendTarget()))
        : '');
    const activeThemeColor = typeof window === 'undefined'
      ? ''
      : String(window.localStorage.getItem('broker_theme_color') || '');

    if (isAuthenticated && accountId) {
      const accountName = window.electron?.window ? terminalBrokerInfo.accountName : '';
      const accountLabel = accountName ? `${accountId} - ${accountName}` : accountId;
      const marginMode = terminalBrokerInfo.marginMode;
      const broker = getWebTerminalTitle();
      const tf         = toV2Timeframe(timeframe);
      // FIX: Browser/Electron chrome follows the rendered active dock tab, not a
      // stale Market Watch or pre-restore selection.
      // Broker display name (discovery/runtime-config) renders once: the server
      // segment drops out only when it repeats the displayed broker name, so an
      // unconfigured broker still shows its server label exactly once.
      const showServer = server && !isSameTerminalLabel(server, broker);
      const title      = `${accountLabel} - ${showServer ? `${server} - ` : ''}${marginMode} - ${broker} - ${desktopToolbarSymbol},${tf}`;

      document.title = title;
      window.electron?.window?.setTitle(title);
    } else {
      const loginTitle = getLoginTitle();
      const showServer = server && !isSameTerminalLabel(server, loginTitle);
      const loggedOutTitle = showServer ? `${loginTitle} - ${server}` : loginTitle;
      document.title = loggedOutTitle;
      window.electron?.window?.setTitle(loggedOutTitle);
    }

    if (isAuthenticated || activeBrokerId || effectiveChromeLogoUrl) {
      applyBrokerChrome({
        brokerId: activeBrokerId,
        brokerName: server,
        logoUrl: effectiveChromeLogoUrl,
        themeColor: activeThemeColor,
      });
    }
  }, [isAuthenticated, accountId, desktopToolbarSymbol, timeframe, terminalBrokerInfo.accountName, terminalBrokerInfo.serverName, terminalBrokerInfo.brokerName, terminalBrokerInfo.logoUrl, terminalBrokerInfo.logoBaseCandidates, terminalBrokerInfo.marginMode]);

  // TODO: Replace with API call to /api/notifications
  // Fetch real notifications from backend
  useEffect(() => {
    // Placeholder for real notification fetching
    // fetchNotifications().then(notifications => {
    //   notifications.forEach(notif => addNotification(notif));
    // });
  }, []);

  // ============================================================================
  // ALL HOOKS MUST BE DECLARED BEFORE ANY EARLY RETURNS
  // This fixes: "Rendered more hooks than during the previous render" error
  // ============================================================================

  // Workspace dialog state
  const [showSaveWorkspaceDialog, setShowSaveWorkspaceDialog] = useState(false);
  const [chartSymbolPicker, setChartSymbolPicker] = useState<ChartSymbolPickerState | null>(null);
  useEffect(() => {
    if (chartSymbolPicker && !hasArrangedChartWindows(dockLayout)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- closes chart symbol picker permanently when arranged chart windows disappear
      setChartSymbolPicker(null);
    }
  }, [chartSymbolPicker, dockLayout]);
  const chartPickerInstruments = useMemo(() => chartEligibleSymbolNames.map(symbol => (
    allSymbols.find((instrument) => {
      const candidate = instrument as { symbol?: unknown; name?: unknown } | string | null | undefined;
      return normalizeSymbolName(
        typeof candidate === 'object' && candidate ? candidate.symbol ?? candidate.name : candidate,
      ) === symbol;
    })
      ?? { symbol }
  )), [allSymbols, chartEligibleSymbolNames]);
  // Concurrent feedback toasts stack vertically at the bottom-left of the chart.
  // Each message gets a fresh id so it owns its own lifetime timer.
  const [feedbackToasts, setFeedbackToasts] = useState<Array<{
    id: number;
    message: UiMessage;
    notice?: ActionFeedbackNotice;
    type: ActionFeedbackType;
    report?: PositionCloseReport;
  }>>([]);
  const feedbackToastSeqRef = useRef(0);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- closes chart symbol picker and account-only panels on auth or account changes without remounting the terminal workspace
    setChartSymbolPicker(null);
    setFeedbackToasts([]);
    useOneClickDisclaimerStore.getState().dismissDisclaimerForSessionChange();
    if (!isAuthenticated) {
      setInitialTradeSnapshotSettledFor('');
      setShowAccountPanel(false);
      setShowSaveWorkspaceDialog(false);
      setOrderPanelOpen(false);
    } else {
      setTradeAuthOpen(false);
      setPendingTradeIntent(null);
    }
  }, [isAuthenticated, accountId]);

  const displayToast = useCallback((
    message: UiMessage,
    type: ActionFeedbackType = 'success',
    report?: PositionCloseReport,
    notice?: ActionFeedbackNotice,
  ) => {
    feedbackToastSeqRef.current += 1;
    const nextToast = { id: feedbackToastSeqRef.current, message, notice, type, report };
    setFeedbackToasts((current) => [
      ...current.filter((item) => (!report || !item.report) && (!notice || !item.notice)).slice(-4),
      nextToast,
    ]);
  }, []);

  const dismissFeedbackToast = useCallback((id: number) => {
    setFeedbackToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    const handleOrderFeedback = (event: Event) => {
      const detail = (event as CustomEvent<OrderFeedbackDetail>).detail;
      if (!detail?.message) return;
      const completedPositionCloseReport = Boolean(
        detail.report
        && detail.type === 'success'
        && getPositionCloseOutcome(detail.report) === 'completed'
      );
      if (completedPositionCloseReport) return;
      displayToast(
        detail.messageParts ?? detail.message,
        detail.type || 'error',
        // Close execution details are never rendered as a second modal sheet.
        // Errors remain visible as a compact, non-modal action notice.
        undefined,
        detail.notice,
      );
    };

    window.addEventListener(ORDER_FEEDBACK_EVENT, handleOrderFeedback);
    return () => window.removeEventListener(ORDER_FEEDBACK_EVENT, handleOrderFeedback);
  }, [displayToast]);

  // Opening the ticket is a navigation action, so it follows the active chart
  // and chart/catalog eligibility. The stricter live-trading gate remains in
  // handleOrderPanelSubmit, where an order can actually be sent.
  const [orderPanelDraft, setOrderPanelDraft] = useState<{
    orderType?: OrderType;
    price?: number;
    side?: 'BUY' | 'SELL';
    volume?: number;
    sl?: number;
    tp?: number;
    slPoints?: number;
    tpPoints?: number;
  } | null>(null);

  useEffect(() => {
    if (!isAuthenticated) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clears pending order draft when session ends without remounting the terminal workspace
      setOrderPanelDraft(null);
    }
  }, [isAuthenticated]);

  const openOrderPanelForSymbol = useCallback((
    requestedSymbol?: unknown,
    requestedPrice?: { bid: number; ask: number },
    requestedDraft?: {
      orderType?: string;
      side?: string;
      price?: number;
      volume?: number;
      sl?: number;
      tp?: number;
      slPoints?: number;
      tpPoints?: number;
    },
  ): boolean => {
    if (!isAuthenticatedRef.current && !hasAuthenticatedTradingSession()) {
      window.dispatchEvent(new Event('rtx:requestTradeLogin'));
      return false;
    }
    if (isReadOnlyAccountSession()) {
      publishOrderFeedback([feedbackLabel('Read-only investor session — trading is disabled')], 'warning');
      return false;
    }
    const explicitSymbol = normalizeSymbolName(requestedSymbol);
    const activeChartSymbol = normalizeSymbolName(
      getActiveChartCommandTarget(selectedSymbol, timeframe).symbol,
    );
    // SUI-T8: honor the Options default-symbol mode for ticket opens without
    // an explicit symbol. `automatic` preserves the active-chart behavior;
    // `last-used` prefers the last traded symbol.
    const targetSymbol = resolveOpenOrderTargetSymbol(selectTradeDefaults(useSettingsStore.getState()), {
      explicitSymbol,
      activeChartSymbol,
      selectedSymbol: normalizeSymbolName(selectedSymbol),
      lastUsedSymbol: useLastSymbolStore.getState().lastSymbol,
    });
    if (!requireNewOrderAuth(targetSymbol)) return false;
    const dialogSymbol = getChartEligibleSymbol(targetSymbol) || getAllowedSymbol(targetSymbol);

    if (!dialogSymbol) {
      publishOrderFeedback([feedbackSymbol(targetSymbol), feedbackValue(' · '), feedbackLabel('New Order'), feedbackValue(': '), feedbackLabel('Unavailable')]);
      return false;
    }

    const tick = useAppStore.getState().ticks[dialogSymbol];
    setOrderPanelSymbol(dialogSymbol);
    setOrderPanelPrice(requestedPrice ?? { bid: tick?.bid || 0, ask: tick?.ask || 0 });
    // Chart prefill (SUI-T10): map the chart draft to the dialog order type;
    // absent/invalid drafts leave the dialog blank as before.
    const draftType = String(requestedDraft?.orderType || '').toLowerCase();
    const draftPrice = Number(requestedDraft?.price);
    // SUI-T10: carry a validated chart/event side into the dialog preselect;
    // absent/invalid sides leave the dialog on its default flow.
    const draftSide = resolveOrderPanelSide(requestedDraft?.side)
      ?? (draftType.startsWith('buy') ? 'BUY' : draftType.startsWith('sell') ? 'SELL' : undefined);
    const sidePrefix = draftSide === 'BUY' ? 'Buy' : draftSide === 'SELL' ? 'Sell' : null;
    const draftPriceField = (Number.isFinite(draftPrice) && draftPrice > 0 ? { price: draftPrice } : {});
    const draftSideField = (draftSide ? { side: draftSide } : {});
    const draftVolume = Number(requestedDraft?.volume);
    const draftSl = Number(requestedDraft?.sl);
    const draftTp = Number(requestedDraft?.tp);
    const draftSlPoints = Number(requestedDraft?.slPoints);
    const draftTpPoints = Number(requestedDraft?.tpPoints);
    const draftExtraFields = {
      ...(Number.isFinite(draftVolume) && draftVolume > 0 ? { volume: draftVolume } : {}),
      ...(Number.isFinite(draftSl) && draftSl > 0 ? { sl: draftSl } : {}),
      ...(Number.isFinite(draftTp) && draftTp > 0 ? { tp: draftTp } : {}),
      ...(Number.isFinite(draftSlPoints) && draftSlPoints > 0 ? { slPoints: draftSlPoints } : {}),
      ...(Number.isFinite(draftTpPoints) && draftTpPoints > 0 ? { tpPoints: draftTpPoints } : {}),
    };
    const hasExtraDraftFields = Object.keys(draftExtraFields).length > 0;
    setOrderPanelDraft(
      draftType.includes('stop') && draftType.includes('limit')
        ? { orderType: sidePrefix ? `${sidePrefix} Stop Limit` : 'Stop Limit Order', ...draftPriceField, ...draftSideField, ...draftExtraFields }
        : draftType.includes('stop')
          ? { orderType: sidePrefix ? `${sidePrefix} Stop` : 'Stop Order', ...draftSideField, ...draftPriceField, ...draftExtraFields }
          : draftType.includes('limit')
            ? { orderType: sidePrefix ? `${sidePrefix} Limit` : 'Limit Order', ...draftSideField, ...draftPriceField, ...draftExtraFields }
            : (draftSide || hasExtraDraftFields ? { ...draftSideField, ...draftExtraFields } : null),
    );
    setOrderPanelSessionKey(currentOrderPanelSessionKey);
    setOrderPanelOpen(true);
    return true;
  }, [currentOrderPanelSessionKey, getAllowedSymbol, getChartEligibleSymbol, selectedSymbol, timeframe]);

  // Keyboard shortcut handlers
  const handleOpenOrderPanel = useCallback((symbol: string, price: { bid: number; ask: number }) => {
    openOrderPanelForSymbol(symbol, price);
  }, [openOrderPanelForSymbol]);

  const handleQuickBuy = useCallback((requestedSymbol?: string) => {
    const targetSymbol = requestedSymbol || getActiveChartCommandTarget().symbol || selectedSymbol;
    if (!targetSymbol) return;
    if (!isOneClickTradingAccepted()) {
      openOrderPanelForSymbol(targetSymbol, undefined, { side: 'BUY' });
      return;
    }
    void placeOrder('BUY', targetSymbol);
  }, [openOrderPanelForSymbol, placeOrder, selectedSymbol]);

  const handleQuickSell = useCallback((requestedSymbol?: string) => {
    const targetSymbol = requestedSymbol || getActiveChartCommandTarget().symbol || selectedSymbol;
    if (!targetSymbol) return;
    if (!isOneClickTradingAccepted()) {
      openOrderPanelForSymbol(targetSymbol, undefined, { side: 'SELL' });
      return;
    }
    void placeOrder('SELL', targetSymbol);
  }, [openOrderPanelForSymbol, placeOrder, selectedSymbol]);

  const handleOpenDOM = useCallback((symbolOrEvent: string | CustomEvent) => {
    const activeSymbol = getActiveChartCommandTarget().symbol;
    const requestedSymbol = typeof symbolOrEvent === 'string'
      ? symbolOrEvent 
      : (symbolOrEvent.detail?.symbol || activeSymbol || selectedSymbol);
    const hasRequestedSymbol = Boolean(normalizeSymbolName(requestedSymbol));
    const targetSymbol = hasRequestedSymbol ? requestedSymbol : (activeSymbol || selectedSymbol);
    const symbol = getChartEligibleSymbol(targetSymbol) || getAllowedSymbol(targetSymbol);
    if (!symbol) return;
    
    if (showDOM && domSymbol === symbol) {
      setShowDOM(false);
    } else {
      openDOM(symbol);
    }
  }, [domSymbol, getAllowedSymbol, getChartEligibleSymbol, openDOM, selectedSymbol, setShowDOM, showDOM]);

  // Workspace handlers
  const handleSaveWorkspace = useCallback(() => {
    console.log('[App] Save workspace triggered');
    setShowSaveWorkspaceDialog(true);
  }, []);

  const handleConfirmSaveWorkspace = useCallback((workspaceName?: string) => {
    console.log('[App] Workspace saved:', workspaceName);
    setShowSaveWorkspaceDialog(false);
    displayToast([feedbackLabel('Save Workspace'), feedbackValue(`: ${workspaceName ?? ''} · `), feedbackLabel('Completed')], 'success');
  }, [displayToast]);

  const handleOpenDataFolder = useCallback(async () => {
    console.log('[App] Open data folder');
    const openDataFolder = window.electron?.shell?.openDataFolder;
    if (!openDataFolder) {
      displayToast([feedbackLabel('Open Data Folder'), feedbackValue(': '), feedbackLabel('Available in the desktop app')], 'error');
      return;
    }

    try {
      const errorMessage = await openDataFolder();
      if (errorMessage) throw new Error(errorMessage);
    } catch (error) {
      console.error('[App] Failed to open data folder:', error);
      displayToast([feedbackLabel('Open Data Folder'), feedbackValue(': '), feedbackLabel('Failed')], 'error');
    }
  }, [displayToast]);

  const handlePrintChart = useCallback(async (request: PrintChartRequest = {}) => {
    console.log('[App] Print chart - Ctrl+P');
    try {
      // Import dynamically to avoid circular dependencies
      const { chartPrinter } = await import('./services/chartPrinter');

      const chartData = request.chartData || await chartPrinter.captureActiveChartData();

      const preferences = request.preferences
        || chartPrinter.getPreferences(accountId || undefined);
      await chartPrinter.printChart(chartData, preferences);
    } catch (error) {
      console.error('[App] Failed to print:', error);
      displayToast(error instanceof Error ? error.message : 'The chart could not be printed.', 'error');
    }
  }, [accountId, displayToast]);

  const handleToggleFullScreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
  }, []);

  useTerminalCommandEvents({
    selectedSymbol,
    setSelectedSymbol,
    timeframe,
    setTimeframe,
    chartType,
    setChartType,
    chartEligibleSymbolNames,
    displayToast,
    placeOrder,
    volume,
    handleOrderPanelSubmit,
    handleOpenDOM,
    handleSaveWorkspace,
    handleOpenDataFolder,
    handlePrintChart,
    getAllowedSymbol,
    getChartEligibleSymbol,
    openOrderPanelForSymbol,
    setShowDataWindow,
    setShowAccountPanel,
    setDockHeight,
    setChartSymbolPicker,
    setShowChartProperties,
    setChartPropsSymbol,
    setChartPropsTimeframe,
    setChartPropsContextId,
    setChartObjectsTarget,
  });


  // Web guests keep public charts and quotes. Private account subscriptions
  // above and every trade mutation remain authenticated independently.
  if (!isAuthenticated && !guestMode) {
    if (isAutoAuthenticating) {
      return <TerminalLoadFallback sessionRestorePending />;
    }

    return <WelcomeTerminal onLogin={handleLoginSuccess} />;
  }

  // Consumed by trading components
  // const currentTick = ticks[selectedSymbol];

  return (
    <TerminalStartupBoundary
      dataReady={!marketInstrumentsSnapshot.loading
        && (!isAuthenticated || (hasInitialAccountSnapshot && initialTradeSnapshotSettledFor === accountId))}
      waitForChart={chartEligibleSymbolNames.length > 0}
    >
    <CommandBusProvider>
      <KeyboardShortcutProvider>
        <GlobalShortcuts
          onOpenOrderPanel={handleOpenOrderPanel}
          onQuickBuy={handleQuickBuy}
          onQuickSell={handleQuickSell}
          onSaveWorkspace={handleSaveWorkspace}
          onOpenDataFolder={handleOpenDataFolder}
          onPrintChart={handlePrintChart}
          onToggleFullScreen={handleToggleFullScreen}
          onOpenDOM={handleOpenDOM}
          selectedSymbol={selectedSymbol}
          isChartPropertiesOpen={showChartProperties}
          isOrderPanelOpen={orderPanelOpen}
        />
        <TerminalViewport
          className="rtx-app-shell flex flex-col h-screen w-full bg-[#131316] text-zinc-300 overflow-hidden font-sans"
          role="main"
          aria-label="Trading terminal"
          data-rtx-authenticated-shell={isAuthenticated ? 'true' : undefined}
          data-rtx-guest-shell={guestMode ? 'true' : undefined}
          {...chartSelectionDiagnosticAttributes}
        >
          {/* 1. Global Menu & Toolbar */}
          <TopToolbar
            profileSymbols={chartEligibleSymbolNames}
            chartType={chartType}
            timeframe={timeframe}
            onChartTypeChange={setChartType}
            onTimeframeChange={commitSelectedTimeframe}
            symbol={desktopToolbarSymbol}
            marketStatus={desktopToolbarMarketStatus}
            accountBrokerName={terminalBrokerInfo.brokerName}
            feedStatus={activeMarketSnapshot}
            onRefreshConnection={refreshDesktopConnection}
            webMenuSlot={drawingSidebarVisible && !isFramelessElectronDesktopShell() ? webRailMenuSlot : null}
            expectWebMenuInRail={drawingSidebarVisible && !isFramelessElectronDesktopShell()}
            desktopDrawingTools={drawingSidebarVisible && isFramelessElectronDesktopShell() ? (
              <WebDrawingToolsRail selectedSymbol={desktopToolbarSymbol} orientation="horizontal" />
            ) : undefined}
            onLoadTemplate={(template) => {
              // Apply chart settings from template
              if (template.chartType) setChartType(template.chartType);
              if (template.timeframe) {
                commitSelectedTimeframe(template.timeframe);
                applyChartTimeframeCommand({ timeframe: template.timeframe }, commitSelectedTimeframe);
              }

              // Emit event for TradingChart to handle grid/volumes/indicators
              const event = new CustomEvent('loadChartTemplate', { detail: template });
              window.dispatchEvent(event);
            }}
          />


          {/* 2. Main Workspace (Full Area Managed by DockManager) */}
          <div className="flex-1 flex overflow-hidden relative">
            <AnnotationEditor />
            <AnnotationTableCellEditor />
            {/* Both runtimes share the full tool set; frameless desktop places it above the workspace. */}
            {drawingSidebarVisible && !isFramelessElectronDesktopShell() && (
              <WebDrawingToolsRail
                selectedSymbol={desktopToolbarSymbol}
                onMenuSlotChange={setWebRailMenuSlot}
              />
            )}
            <WebDrawingSelectionToolbar />
            {/* Center Content: Chart + DOM + Account Panel */}
            <div className="flex-1 flex bg-[#0d0d11] relative min-w-0 overflow-hidden">
              {/* Chart Area */}
              <div className="flex-1 flex flex-col min-w-0 min-h-0 relative">

                <div className="flex-1 flex flex-col w-full h-full min-h-0 relative">
                  <FavoriteDrawingToolsToolbar />
                  <ErrorBoundary>
                    <DockWorkspace
                      globalChartType={chartType}
                      globalTimeframe={timeframe}
                      allSymbols={allSymbols}
                      chartSymbols={preferredChartCandidateSymbolNames}
                      tradeSymbols={tradeEligibleSymbolNames}
                      activeMarketSnapshot={activeMarketSnapshot}
                      marketInstrumentsSnapshot={marketInstrumentsSnapshot}
                      selectedSymbol={selectedSymbol}
                      chartRuntimeEnabled={chartRuntimeReady}
                      retainedGuestCharts={guestChartLoginContinuity.retainedCharts}
                      onSymbolSelect={handleSymbolSelect}
                      onClosePosition={workspaceClosePosition}
                      onModifyPosition={workspaceModifyPosition}
                      onCancelOrder={workspaceCancelOrder}
                      onCancelBulkOrders={workspaceCancelBulkOrders}
                      onCancelOrderWithoutConfirm={workspaceCancelOrderWithoutConfirm}
                      onCloseBulk={workspaceCloseBulk}
                    />
                  </ErrorBoundary>
                </div>
              </div>

              <FloatingTerminalPanels
                panels={floatingPanels}
                onCloseBulk={handleCloseBulk}
                onPlaceOrder={handleDepthOrder}
              />

              {/* Account Panel (Right Side) */}
              {showAccountPanel && (
                <Suspense fallback={null}>
                  <LazyAccountPanel
                    onClose={() => setShowAccountPanel(false)}
                    // eslint-disable-next-line react-hooks/refs -- passes legacy WebSocket ref snapshot to AccountPanel without changing prop contract
                    wsConnection={wsRef.current}
                  />
                </Suspense>
              )}
            </div>
          </div>

          {/* 4. Status Bar */}
          {/* FIX: Status chrome must identify the chart the user can actually see. */}
          <StatusBar
            wsRef={wsRef}
            // eslint-disable-next-line react-hooks/refs -- passes latest committed reconnect callback ref to StatusBar without extra renders
            reconnectCallback={reconnectCallbackRef.current || undefined}
            symbol={desktopToolbarSymbol}
            timeframe={timeframe}
            marketStatus={desktopToolbarMarketStatus}
          />

          {/* OTA Update Banner (fixed overlay, top-right) */}
          <UpdateBanner />

          {/* Headless Components */}
          {/* eslint-disable-next-line react-hooks/refs -- passes legacy WebSocket ref snapshot to AlertsContainer without changing prop contract */}
          <AlertsContainer wsConnection={wsRef.current} />

          {/* Order Panel Dialog (F9) */}
          {orderPanelOpen && (
            <ErrorBoundary label="New Order">
              <OrderPanelDialog
                isOpen
                onClose={() => { setOrderPanelOpen(false); setOrderPanelDraft(null); }}
                symbol={orderPanelSymbol || selectedSymbol}
                currentPrice={orderPanelPrice}
                onSubmitOrder={handleOrderPanelSubmit}
                marketStatus={selectedMarketStatus}
                symbols={isAuthenticated ? allowedSymbolNames : undefined}
                instruments={marketInstrumentsSnapshot.symbols}
                initialOrderType={orderPanelDraft?.orderType}
                initialPrice={orderPanelDraft?.price}
                initialSide={orderPanelDraft?.side}
                initialVolume={orderPanelDraft?.volume}
                initialSl={orderPanelDraft?.sl}
                initialTp={orderPanelDraft?.tp}
                initialSlPoints={orderPanelDraft?.slPoints}
                initialTpPoints={orderPanelDraft?.tpPoints}
              />
            </ErrorBoundary>
          )}

          <ChartModifyPositionDialogHost
            onClosePosition={handleClosePosition}
            resolveAllowedSymbol={getAllowedSymbol}
          />

          {tradeAuthOpen && <Suspense fallback={null}><TradeAuthDialog
            isOpen={tradeAuthOpen}
            intent={pendingTradeIntent}
            initialMode={tradeAuthInitialMode}
            onClose={handleTradeAuthClose}
            onAuthenticated={handleTradeAuthenticated}
          /></Suspense>}

          {/* Save Workspace Dialog (Ctrl+S) */}
          {showSaveWorkspaceDialog && (
            <Suspense fallback={null}>
            <LazySaveWorkspaceDialog
              onConfirm={handleConfirmSaveWorkspace}
              onCancel={() => setShowSaveWorkspaceDialog(false)}
              workspaceData={{
                charts: [], // charts are in layout now
                layout: { dockHeight },
                marketWatch: { selectedSymbol },
                orderPanel: { volume }
              }}
              userId={accountId}
              accountId={accountId}
            />
            </Suspense>
          )}

          {chartSymbolPicker && (chartSymbolPicker.anchor ? (
            <ChartSymbolDropdown
              symbols={chartEligibleSymbolNames}
              currentSymbol={findChartPanelById(dockLayout, chartSymbolPicker.panelId)?.props?.symbol}
              anchor={chartSymbolPicker.anchor}
              onClose={() => setChartSymbolPicker(null)}
              onSelect={symbol => {
                const sessionScope = getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
                if (sessionScope !== chartSymbolPicker.sessionScope) return;
                if (changeChartPanelSymbol(chartSymbolPicker.panelId, symbol, chartEligibleSymbolNames, timeframe)) {
                  const normalized = writePersistedSelectedSymbol(symbol);
                  setSelectedSymbol(normalized);
                }
              }}
            />
          ) : (
            <Suspense fallback={null}>
            <LazySymbolsDialog
              isOpen
              title="Change chart symbol"
              chartActionLabel="Apply"
              instruments={chartPickerInstruments}
              initialSymbol={findChartPanelById(dockLayout, chartSymbolPicker.panelId)?.props?.symbol}
              onClose={() => setChartSymbolPicker(null)}
              onOpenChart={symbol => {
                const sessionScope = getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
                if (sessionScope !== chartSymbolPicker.sessionScope) return;
                if (changeChartPanelSymbol(chartSymbolPicker.panelId, symbol, chartEligibleSymbolNames, timeframe)) {
                  const normalized = writePersistedSelectedSymbol(symbol);
                  setSelectedSymbol(normalized);
                }
              }}
            />
            </Suspense>
          ))}

          {/* Compact action notices; successful position closes intentionally stay silent. */}
          {feedbackToasts.length > 0 && (() => {
            const chartHost = typeof document !== 'undefined'
              ? (document.querySelector('.rtx-chart-panel[data-chart-panel-active="true"]')
                ?? document.querySelector('.rtx-chart-panel'))
              : null;
            const toastStack = (
              <div className="rtx-action-feedback-stack">
                {feedbackToasts.map((feedbackToast) => (
                  <ActionFeedbackToast
                    key={feedbackToast.id}
                    durationMs={resolveActionFeedbackDurationMs(feedbackToast.type, feedbackToast.report)}
                    message={feedbackToast.message}
                    notice={feedbackToast.notice}
                    onDismiss={() => dismissFeedbackToast(feedbackToast.id)}
                    report={feedbackToast.report}
                    tone={resolveActionFeedbackTone(feedbackToast.type, feedbackToast.report)}
                  />
                ))}
              </div>
            );
            return chartHost ? createPortal(toastStack, chartHost) : toastStack;
          })()}

          {/* Last Symbol Trading Panel */}
          {lastSymbolPanelVisible && (
            <Suspense fallback={null}>
              <LazyLastSymbolPanel symbol={desktopToolbarSymbol} />
            </Suspense>
          )}

          {/* Notification Toast Container */}
          <ToastContainer
            avoidActionFeedback={false}
            notifications={activeToasts}
          />

          {/* Global Confirm Dialog */}
          <ConfirmDialog />

          {/* Bulk close confirmation sheet: handleCloseBulk awaits this
              store-backed dialog via confirmBulkCloseForSession. */}
          <BulkCloseConfirmDialog />

          {/* dealing begin */}
          {isAuthenticated && (
            <ErrorBoundary label="Dealing" fallback={null}>
              <Suspense fallback={null}>
                <LazyDealingShellHost
                  accountId={accountId}
                  getAccountLogin={getLiveTradingLogin}
                />
              </Suspense>
            </ErrorBoundary>
          )}
          {/* dealing end */}
          {/* One Click Trading Disclaimer / Terms & Conditions sheet */}
          <OneClickDisclaimerDialog globalHost />

          {/* Indicator Navigator (Insert > Indicators, toolbar button) */}
          <IndicatorNavigatorHost selectedSymbol={selectedSymbol} timeframe={timeframe} />

          {/* Chart Properties Dialog (F8) */}
          {showChartProperties && (
            <Suspense fallback={null}>
              <LazyChartPropertiesDialog
                isOpen
                onClose={() => setShowChartProperties(false)}
                symbol={chartPropsSymbol}
                timeframe={chartPropsTimeframe as Timeframe}
                targetContextId={chartPropsContextId}
                currentChartType={getDockPanelChartType(dockLayout, chartPropsContextId, chartType)}
                onChartTypeChange={(nextChartType) => {
                  commandBus.dispatch({
                    type: 'SET_CHART_TYPE',
                    payload: {
                      chartType: nextChartType,
                      targetContextId: chartPropsContextId,
                    },
                  });
                }}
              />
            </Suspense>
          )}

          {chartObjectsTarget && (
            <Suspense fallback={null}>
              <LazyChartObjectsDialog
                isOpen
                targetContextId={chartObjectsTarget.targetContextId}
                symbol={chartObjectsTarget.symbol}
                timeframe={chartObjectsTarget.timeframe}
                onClose={() => setChartObjectsTarget(null)}
              />
            </Suspense>
          )}
        </TerminalViewport>
      </KeyboardShortcutProvider>

    </CommandBusProvider>
    </TerminalStartupBoundary>
  );
}

export default App;
