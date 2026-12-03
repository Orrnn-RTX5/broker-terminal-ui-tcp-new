import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type MouseEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Pause, Pencil, Play, RotateCcw } from 'lucide-react';
import { ContextMenu, type ContextMenuItemConfig } from '../../../components/ui/ContextMenu';
import { Icon } from '../../../components/ui/Icon';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { onCommittedBrokerAccountSessionScopeChange } from '../../../services/brokerSession';
import { useIsReadOnlySession } from '../../../services/readOnlySession';
import {
  AlertsServiceError,
  createPriceAlert,
  deletePriceAlert,
  fetchPriceAlerts,
  replacePriceAlert,
  type AlertAction,
  type AlertMt5Metadata,
  type AlertSound,
  type AlertSource,
  type AlertsErrorKind,
  type ServerAlertCondition,
  type ServerPriceAlert,
} from '../../../services/alertsService';
import {
  createLocalTimeAlert,
  deleteLocalTimeAlert,
  getMergedServerAlertsList,
  getServerAlertMonitorSnapshot,
  recordCreatedServerAlert,
  recordDeletedServerAlert,
  replaceLocalTimeAlert,
  subscribeServerAlertMonitor,
  syncServerAlertsList,
  toggleServerAlertEnabled,
} from '../../../services/serverPriceAlertMonitor';
import {
  readRegisteredCatalogSymbols,
  readRegisteredSymbolPriceSpec,
} from '../../../services/dailyChangePriceModeRegistry';
import { useAppStore } from '../../../store/useAppStore';
import { formatPrice } from '../../../utils/symbolUtils';
import { getCurrentBrokerAccountSessionScopeKey } from '../sessionScope';
import './alerts-tab.css';

const ALERT_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  year: '2-digit',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const ALERT_FILTER_TABS = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'triggered', label: 'Triggered' },
] as const;

const ALERT_CONDITIONS: readonly { value: ServerAlertCondition; label: string }[] = [
  { value: 'above', label: 'Above' },
  { value: 'below', label: 'Below' },
  { value: 'cross', label: 'Cross' },
];

const ALERT_SOURCES: readonly { value: AlertSource; label: string }[] = [
  { value: 'bid', label: 'Bid' },
  { value: 'ask', label: 'Ask' },
  { value: 'last', label: 'Last' },
  { value: 'time', label: 'Time' },
];

const ALERT_ACTIONS: readonly { value: AlertAction; label: string }[] = [
  { value: 'sound', label: 'Sound' },
  { value: 'notification', label: 'Notification' },
];

const ALERT_SOUNDS: readonly { value: AlertSound; label: string }[] = [
  { value: 'alert', label: 'Alert' },
  { value: 'chime', label: 'Chime' },
  { value: 'ok', label: 'OK' },
  { value: 'timeout', label: 'Timeout' },
];

const MAX_ITERATIONS_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '1', label: '1' },
  { value: '2', label: '2' },
  { value: '3', label: '3' },
  { value: '5', label: '5' },
  { value: '10', label: '10' },
  { value: '50', label: '50' },
  { value: '100', label: '100' },
  { value: '0', label: 'Unlimited' },
];

type AlertFilter = (typeof ALERT_FILTER_TABS)[number]['id'];

const CONDITION_LABEL: Record<ServerAlertCondition, string> = {
  above: 'Above',
  below: 'Below',
  cross: 'Cross',
};

const SOURCE_LABEL: Record<AlertSource, string> = {
  bid: 'Bid',
  ask: 'Ask',
  last: 'Last',
  time: 'Time',
};

const SOUND_LABEL: Record<AlertSound, string> = {
  alert: 'Alert',
  chime: 'Chime',
  ok: 'OK',
  timeout: 'Timeout',
};

const formatAlertTimestamp = (timestampMs: number | null | undefined): string => (
  timestampMs && timestampMs > 0 ? ALERT_DATE_TIME_FORMATTER.format(new Date(timestampMs)) : '—'
);

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatDatetimeLocalInput = (timestampMs: number | null | undefined): string => {
  if (!timestampMs || !Number.isFinite(timestampMs) || timestampMs <= 0) return '';
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
};

const parseDatetimeLocalInput = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] ? Number(match[6]) : 0;
    const ms = new Date(year, month - 1, day, hour, minute, second).getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const formatIterations = (item: ServerPriceAlert): string => {
  const count = item.iterationCount ?? 0;
  const maxLabel = item.maxIterations === null || item.maxIterations === undefined ? '∞' : String(item.maxIterations);
  return `${count} / ${maxLabel}`;
};

const EMPTY_SYMBOL_KEYS: string[] = [];
const EMPTY_DELETING_IDS: ReadonlySet<number> = new Set();

interface AlertsFeedState {
  scope: string;
  alerts: ServerPriceAlert[];
  loading: boolean;
  loaded: boolean;
  errorKind: AlertsErrorKind | null;
  errorMessage: string | null;
  deletingIds: ReadonlySet<number>;
}

interface AlertsDraftState {
  scope: string;
  showCreateForm: boolean;
  editingAlertId: number | null;
  source: AlertSource;
  symbol: string | null;
  condition: ServerAlertCondition;
  price: string;
  targetTime: string;
  action: AlertAction;
  sound: AlertSound;
  expiration: string;
  timeoutSec: string;
  maxIterations: string;
  message: string;
  error: string | null;
  submitting: boolean;
}

const createEmptyFeedState = (scope: string): AlertsFeedState => ({
  scope,
  alerts: [],
  loading: false,
  loaded: false,
  errorKind: null,
  errorMessage: null,
  deletingIds: EMPTY_DELETING_IDS,
});

const createDefaultDraftState = (scope: string): AlertsDraftState => ({
  scope,
  showCreateForm: false,
  editingAlertId: null,
  source: 'bid',
  symbol: null,
  condition: 'above',
  price: '',
  targetTime: '',
  action: 'sound',
  sound: 'alert',
  expiration: '',
  timeoutSec: '10',
  maxIterations: '1',
  message: '',
  error: null,
  submitting: false,
});

interface AlertsTabProps {
  active?: boolean;
}

export function AlertsTab({ active = true }: AlertsTabProps) {
  const tr = useUiTranslation();
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  const isReadOnly = useIsReadOnlySession();
  const selectedSymbol = useAppStore((state) => state.selectedSymbol);
  const sessionScopeKey = useSyncExternalStore(
    onCommittedBrokerAccountSessionScopeChange,
    getCurrentBrokerAccountSessionScopeKey,
    getCurrentBrokerAccountSessionScopeKey,
  );
  const activeScope = isAuthenticated ? `auth:${sessionScopeKey}` : 'anon';

  const [feedState, setFeedState] = useState<AlertsFeedState>(() => createEmptyFeedState(activeScope));
  const [draftState, setDraftState] = useState<AlertsDraftState>(() => createDefaultDraftState(activeScope));
  const [filter, setFilter] = useState<AlertFilter>('all');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; alert: ServerPriceAlert } | null>(null);
  const monitorRevision = useSyncExternalStore(
    subscribeServerAlertMonitor,
    getServerAlertMonitorSnapshot,
    getServerAlertMonitorSnapshot,
  );

  const currentFeed = feedState.scope === activeScope ? feedState : createEmptyFeedState(activeScope);
  const draft = draftState.scope === activeScope ? draftState : createDefaultDraftState(activeScope);
  const showCreateForm = draft.showCreateForm;
  const editingAlertId = draft.editingAlertId;
  const formSource = draft.source;
  const formSymbol = draft.symbol ?? (selectedSymbol || '');
  const formCondition = draft.condition;
  const formPrice = draft.price;
  const formTargetTime = draft.targetTime;
  const formAction = draft.action;
  const formSound = draft.sound;
  const formExpiration = draft.expiration;
  const formTimeoutSec = draft.timeoutSec;
  const formMaxIterations = draft.maxIterations;
  const formMessage = draft.message;
  const formError = draft.error;
  const submitting = draft.submitting;
  const rawAlerts = currentFeed.alerts;
  const alerts = useMemo(() => {
    void monitorRevision;
    return getMergedServerAlertsList(activeScope, rawAlerts);
  }, [activeScope, monitorRevision, rawAlerts]);
  const loading = active && currentFeed.loading;
  const loaded = currentFeed.loaded;
  const errorKind = currentFeed.errorKind;
  const errorMessage = currentFeed.errorMessage;
  const deletingIds = currentFeed.deletingIds;

  // Only subscribe to tick symbol keys when visible with the create form open;
  // useShallow ignores price updates on already-present symbols.
  const tickSymbols = useAppStore(
    useShallow((state) => (
      active && showCreateForm && !isReadOnly
        ? Object.keys(state.ticks ?? {}).filter(Boolean)
        : EMPTY_SYMBOL_KEYS
    )),
  );

  const controllerRef = useRef<AbortController | null>(null);
  const activeScopeRef = useRef(activeScope);

  useEffect(() => {
    activeScopeRef.current = activeScope;
  }, [activeScope]);

  const registeredCatalogSymbols = readRegisteredCatalogSymbols();
  const knownCatalogSymbolSet = useMemo(() => {
    const names = new Set<string>();
    for (const sym of registeredCatalogSymbols) {
      const normalized = sym.trim().toUpperCase();
      if (normalized) names.add(normalized);
    }
    return names;
  }, [registeredCatalogSymbols]);

  const availableSymbols = useMemo(() => {
    const names = new Set<string>();
    if (selectedSymbol) names.add(selectedSymbol);
    for (const sym of tickSymbols) {
      if (sym) names.add(sym);
    }
    for (const sym of knownCatalogSymbolSet) {
      names.add(sym);
    }
    return Array.from(names);
  }, [knownCatalogSymbolSet, selectedSymbol, tickSymbols]);

  const load = useCallback(async (requestScope: string) => {
    if (!isAuthenticated || activeScopeRef.current !== requestScope) {
      return;
    }

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setFeedState((prev) => {
      const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
      return { ...base, loading: true };
    });
    try {
      const next = await fetchPriceAlerts({ signal: controller.signal });
      if (controller.signal.aborted || activeScopeRef.current !== requestScope) return;
      syncServerAlertsList(requestScope, next);
      const sorted = next.slice().sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
      setFeedState((prev) => {
        const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
        return {
          ...base,
          alerts: sorted,
          loading: false,
          loaded: true,
          errorKind: null,
          errorMessage: null,
        };
      });
    } catch (error) {
      if (controller.signal.aborted || activeScopeRef.current !== requestScope) return;
      const nextErrorKind: AlertsErrorKind = error instanceof AlertsServiceError ? error.kind : 'failed';
      const nextErrorMessage = error instanceof AlertsServiceError
        ? error.message
        : tr('Could not load price alerts');
      setFeedState((prev) => {
        const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
        return {
          ...base,
          loading: false,
          loaded: true,
          errorKind: nextErrorKind,
          errorMessage: nextErrorMessage,
        };
      });
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    }
  }, [isAuthenticated, tr]);

  useEffect(() => {
    if (!active || !isAuthenticated) {
      controllerRef.current?.abort();
      controllerRef.current = null;
      return undefined;
    }
    let disposed = false;
    const requestScope = activeScope;
    void Promise.resolve().then(() => {
      if (!disposed) void load(requestScope);
    });
    return () => {
      disposed = true;
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [active, activeScope, isAuthenticated, load]);

  const updateDraft = useCallback((updater: (base: AlertsDraftState) => AlertsDraftState) => {
    const requestScope = activeScope;
    setDraftState((prev) => updater(prev.scope === requestScope ? prev : createDefaultDraftState(requestScope)));
  }, [activeScope]);

  const handleOpenCreate = useCallback(() => {
    if (isReadOnly) return;
    const firstTickSymbol = Object.keys(useAppStore.getState().ticks ?? {}).find(Boolean) ?? '';
    updateDraft((base) => {
      const nextOpen = !base.showCreateForm || base.editingAlertId !== null;
      if (!nextOpen) {
        return { ...base, showCreateForm: false, editingAlertId: null, error: null };
      }
      const wasEditing = base.editingAlertId !== null;
      const defaultSym = (wasEditing ? null : base.symbol) || selectedSymbol || firstTickSymbol;
      let nextPrice = wasEditing ? '' : base.price;
      if (!nextPrice && defaultSym) {
        const tick = useAppStore.getState().ticks[defaultSym];
        const seedPrice = tick?.bid && tick.bid > 0 ? tick.bid : tick?.ask;
        if (seedPrice && Number.isFinite(seedPrice) && seedPrice > 0) {
          const digits = readRegisteredSymbolPriceSpec(defaultSym).digits ?? 5;
          nextPrice = seedPrice.toFixed(digits);
        }
      }
      return {
        ...(wasEditing ? createDefaultDraftState(base.scope) : base),
        showCreateForm: true,
        editingAlertId: null,
        symbol: defaultSym || null,
        price: nextPrice,
        error: null,
      };
    });
  }, [isReadOnly, selectedSymbol, updateDraft]);

  const handleStartEdit = useCallback((item: ServerPriceAlert) => {
    if (isReadOnly) return;
    const itemSource = item.source ?? 'bid';
    const digits = item.symbol ? (readRegisteredSymbolPriceSpec(item.symbol).digits ?? 5) : 5;
    updateDraft((base) => ({
      ...base,
      showCreateForm: true,
      editingAlertId: item.id,
      source: itemSource,
      symbol: item.symbol ? item.symbol.toUpperCase() : '',
      condition: item.condition,
      price: itemSource === 'time' ? '' : formatPrice(item.price, digits),
      targetTime: itemSource === 'time' ? formatDatetimeLocalInput(item.targetTimeMs) : '',
      action: item.action ?? 'notification',
      sound: item.sound ?? 'alert',
      expiration: formatDatetimeLocalInput(item.expiresAt),
      timeoutSec: String(item.timeoutSec ?? 10),
      maxIterations: item.maxIterations === null ? '0' : String(item.maxIterations ?? 1),
      message: item.message || '',
      error: null,
    }));
  }, [isReadOnly, updateDraft]);

  const handleToggleEnabled = useCallback((item: ServerPriceAlert) => {
    if (isReadOnly) return;
    if (item.expired && !item.triggered) return;
    toggleServerAlertEnabled(activeScope, item.id);
  }, [activeScope, isReadOnly]);

  const handleRowContextMenu = useCallback((event: MouseEvent<HTMLTableRowElement>, item: ServerPriceAlert) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ x: event.clientX, y: event.clientY, alert: item });
  }, []);

  const handleCreateSubmit = useCallback(async (event: FormEvent) => {
    event.preventDefault();
    if (isReadOnly) return;
    const requestScope = activeScope;

    let expiresAt: number | null = null;
    if (formExpiration.trim()) {
      expiresAt = parseDatetimeLocalInput(formExpiration);
      if (expiresAt === null) {
        updateDraft((base) => ({ ...base, error: tr('Valid expiration time is required') }));
        return;
      }
    }

    const parsedTimeout = Number(formTimeoutSec.trim() === '' ? '0' : formTimeoutSec);
    if (!Number.isFinite(parsedTimeout) || parsedTimeout < 0) {
      updateDraft((base) => ({ ...base, error: tr('Timeout must be 0 or greater') }));
      return;
    }
    const timeoutSec = Math.trunc(parsedTimeout);

    const parsedMaxIter = formMaxIterations === '0' ? null : Math.max(1, Math.trunc(Number(formMaxIterations) || 1));

    if (formSource === 'time') {
      const targetTimeMs = parseDatetimeLocalInput(formTargetTime);
      if (targetTimeMs === null) {
        updateDraft((base) => ({ ...base, error: tr('Valid target time is required') }));
        return;
      }
      const mt5Meta: AlertMt5Metadata = {
        source: 'time',
        action: formAction,
        sound: formSound,
        expiresAt,
        timeoutSec,
        maxIterations: parsedMaxIter,
        targetTimeMs,
      };
      updateDraft((base) => ({ ...base, submitting: true, error: null }));
      try {
        if (editingAlertId !== null) {
          if (editingAlertId > 0) {
            await deletePriceAlert(editingAlertId);
            if (activeScopeRef.current !== requestScope) return;
            recordDeletedServerAlert(requestScope, editingAlertId);
            setFeedState((prev) => {
              const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
              return {
                ...base,
                alerts: base.alerts.filter((item) => item.id !== editingAlertId),
                loaded: true,
              };
            });
            createLocalTimeAlert(requestScope, {
              message: formMessage.trim(),
              targetTimeMs,
              mt5Meta,
            });
          } else {
            replaceLocalTimeAlert(requestScope, editingAlertId, {
              message: formMessage.trim(),
              targetTimeMs,
              mt5Meta,
            });
          }
        } else {
          createLocalTimeAlert(requestScope, {
            message: formMessage.trim(),
            targetTimeMs,
            mt5Meta,
          });
        }
        setDraftState((prev) => {
          const base = prev.scope === requestScope ? prev : createDefaultDraftState(requestScope);
          return {
            ...base,
            message: '',
            showCreateForm: false,
            editingAlertId: null,
            error: null,
            submitting: false,
          };
        });
      } catch (error) {
        if (activeScopeRef.current !== requestScope) return;
        const nextError = error instanceof Error ? error.message : tr('Failed to create price alert');
        setDraftState((prev) => {
          const base = prev.scope === requestScope ? prev : createDefaultDraftState(requestScope);
          return { ...base, error: nextError, submitting: false };
        });
      }
      return;
    }

    const cleanSymbol = formSymbol.trim().toUpperCase();
    const numericPrice = Number(formPrice);
    if (!cleanSymbol) {
      updateDraft((base) => ({ ...base, error: tr('Symbol is required') }));
      return;
    }
    const hasLoadedCatalog = knownCatalogSymbolSet.size > 0;
    const isKnownSymbol = hasLoadedCatalog
      ? knownCatalogSymbolSet.has(cleanSymbol) || tickSymbols.some((sym) => sym.trim().toUpperCase() === cleanSymbol)
      : /[A-Z]/.test(cleanSymbol) && /^[A-Z0-9._/#-]+$/.test(cleanSymbol);
    if (!isKnownSymbol) {
      updateDraft((base) => ({ ...base, error: tr('Invalid or unknown symbol') }));
      return;
    }
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      updateDraft((base) => ({ ...base, error: tr('Target price must be greater than 0') }));
      return;
    }

    const mt5Meta: AlertMt5Metadata = {
      source: formSource,
      action: formAction,
      sound: formSound,
      expiresAt,
      timeoutSec,
      maxIterations: parsedMaxIter,
      targetTimeMs: null,
    };

    updateDraft((base) => ({ ...base, submitting: true, error: null }));
    try {
      const input = {
        symbol: cleanSymbol,
        condition: formCondition,
        price: numericPrice,
        message: formMessage.trim() || undefined,
      };
      if (editingAlertId !== null) {
        if (editingAlertId > 0) {
          const { created, deletedId } = await replacePriceAlert(editingAlertId, input);
          if (activeScopeRef.current !== requestScope) return;
          recordDeletedServerAlert(requestScope, deletedId);
          recordCreatedServerAlert(requestScope, created, mt5Meta);
          setFeedState((prev) => {
            const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
            return {
              ...base,
              alerts: [created, ...base.alerts.filter((item) => item.id !== editingAlertId && item.id !== created.id)],
              loaded: true,
              errorKind: null,
              errorMessage: null,
            };
          });
        } else {
          const created = await createPriceAlert(input);
          if (activeScopeRef.current !== requestScope) return;
          deleteLocalTimeAlert(requestScope, editingAlertId);
          recordCreatedServerAlert(requestScope, created, mt5Meta);
          setFeedState((prev) => {
            const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
            return {
              ...base,
              alerts: [created, ...base.alerts.filter((item) => item.id !== created.id)],
              loaded: true,
              errorKind: null,
              errorMessage: null,
            };
          });
        }
      } else {
        const created = await createPriceAlert(input);
        if (activeScopeRef.current !== requestScope) return;
        recordCreatedServerAlert(requestScope, created, mt5Meta);
        setFeedState((prev) => {
          const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
          return {
            ...base,
            alerts: [created, ...base.alerts.filter((item) => item.id !== created.id)],
            loaded: true,
            errorKind: null,
            errorMessage: null,
          };
        });
      }
      setDraftState((prev) => {
        const base = prev.scope === requestScope ? prev : createDefaultDraftState(requestScope);
        return {
          ...base,
          message: '',
          showCreateForm: false,
          editingAlertId: null,
          error: null,
          submitting: false,
        };
      });
    } catch (error) {
      if (activeScopeRef.current !== requestScope) return;
      const nextError = error instanceof Error ? error.message : tr('Failed to create price alert');
      setDraftState((prev) => {
        const base = prev.scope === requestScope ? prev : createDefaultDraftState(requestScope);
        return { ...base, error: nextError, submitting: false };
      });
    }
  }, [
    activeScope,
    editingAlertId,
    formAction,
    formCondition,
    formExpiration,
    formMaxIterations,
    formMessage,
    formPrice,
    formSound,
    formSource,
    formSymbol,
    formTargetTime,
    formTimeoutSec,
    isReadOnly,
    knownCatalogSymbolSet,
    tickSymbols,
    tr,
    updateDraft,
  ]);

  const handleDelete = useCallback(async (id: number) => {
    if (isReadOnly) return;
    const requestScope = activeScope;
    if (id < 0) {
      deleteLocalTimeAlert(requestScope, id);
      return;
    }
    setFeedState((prev) => {
      const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
      const nextDeleting = new Set(base.deletingIds);
      nextDeleting.add(id);
      return { ...base, deletingIds: nextDeleting };
    });
    try {
      await deletePriceAlert(id);
      if (activeScopeRef.current !== requestScope) return;
      recordDeletedServerAlert(requestScope, id);
      setFeedState((prev) => {
        const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
        const nextDeleting = new Set(base.deletingIds);
        nextDeleting.delete(id);
        return {
          ...base,
          alerts: base.alerts.filter((item) => item.id !== id),
          deletingIds: nextDeleting,
        };
      });
    } catch (error) {
      if (activeScopeRef.current !== requestScope) return;
      const nextErrorKind: AlertsErrorKind = error instanceof AlertsServiceError ? error.kind : 'failed';
      const nextErrorMessage = error instanceof Error ? error.message : tr('Failed to delete price alert');
      setFeedState((prev) => {
        const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
        const nextDeleting = new Set(base.deletingIds);
        nextDeleting.delete(id);
        return {
          ...base,
          errorKind: nextErrorKind,
          errorMessage: nextErrorMessage,
          deletingIds: nextDeleting,
        };
      });
    }
  }, [activeScope, isReadOnly, tr]);

  const { activeCount, triggeredCount, disabledCount, expiredCount } = useMemo(() => {
    let activeTotal = 0;
    let triggeredTotal = 0;
    let disabledTotal = 0;
    let expiredTotal = 0;
    for (const item of alerts) {
      if (item.triggered) triggeredTotal += 1;
      else if (item.expired) expiredTotal += 1;
      else if (item.enabled === false) disabledTotal += 1;
      else activeTotal += 1;
    }
    return {
      activeCount: activeTotal,
      triggeredCount: triggeredTotal,
      disabledCount: disabledTotal,
      expiredCount: expiredTotal,
    };
  }, [alerts]);

  const visibleAlerts = useMemo(() => alerts.filter((item) => {
    if (filter === 'active') return !item.triggered && !item.expired && item.enabled !== false;
    if (filter === 'triggered') return item.triggered;
    return true;
  }), [alerts, filter]);

  if (!isAuthenticated) {
    return (
      <div className="rtx-alerts-tab" data-testid="alerts-tab">
        <div className="rtx-alerts-toolbar rtx-trade-view-bar" data-dock-inner-header="true">
          <span className="rtx-trade-subtab-btn" aria-selected="true" style={{ cursor: 'default' }}>
            {tr('Alerts')}
          </span>
        </div>
        <div className="rtx-alerts-state rtx-alerts-state--centered" role="status">
          {tr('Sign in to manage server price alerts')}
        </div>
      </div>
    );
  }

  let stateMessage: string | null = null;
  if (!loaded && loading) stateMessage = tr('Loading price alerts…');
  else if (loaded && errorKind === 'unavailable' && alerts.length === 0) stateMessage = tr('Price alerts service is unavailable on this server');
  else if (loaded && errorKind && alerts.length === 0) stateMessage = errorMessage || tr('Could not load price alerts');
  else if (loaded && visibleAlerts.length === 0) stateMessage = tr('No price alerts configured');

  return (
    <div className="rtx-alerts-tab" data-testid="alerts-tab">
      <div className="rtx-alerts-toolbar rtx-trade-view-bar" role="tablist" aria-label={tr('Alert filters')} data-dock-inner-header="true">
        <div className="rtx-alerts-toolbar__tabs">
          {ALERT_FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              onClick={() => setFilter((current) => (tab.id !== 'all' && current === tab.id ? 'all' : tab.id))}
              className="rtx-trade-subtab-btn"
            >
              {tr(tab.label)}
            </button>
          ))}
        </div>
        <div className="rtx-alerts-toolbar__meta">
          {errorMessage && alerts.length > 0 ? (
            <span className="rtx-alerts-banner" role="status">{errorMessage}</span>
          ) : null}
          {isReadOnly ? (
            <span className="rtx-alerts-banner" role="status" title={tr('Read-only investor session')}>
              {tr('Read-Only')}
            </span>
          ) : null}
          <span className="rtx-alerts-toolbar__count">
            {visibleAlerts.length} {tr('records')}
          </span>
          <button
            type="button"
            className="rtx-alerts-btn rtx-alerts-btn--primary"
            disabled={isReadOnly}
            title={isReadOnly ? tr('Read-only investor session') : undefined}
            onClick={handleOpenCreate}
          >
            <Icon name="plus" size="xs" />
            <span>{showCreateForm && !isReadOnly ? tr('Cancel') : tr('New Alert')}</span>
          </button>
          <button
            type="button"
            className="rtx-alerts-btn"
            title={tr('Refresh')}
            aria-label={tr('Refresh')}
            disabled={loading}
            onClick={() => { void load(activeScope); }}
          >
            <Icon name="refresh" size="xs" className={loading ? 'animate-spin' : ''} />
            <span>{loading ? tr('Loading…') : tr('Refresh')}</span>
          </button>
        </div>
      </div>

      {showCreateForm && !isReadOnly ? (
        <form className="rtx-alerts-form" onSubmit={(event) => { void handleCreateSubmit(event); }}>
          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Source')}</span>
            <select
              className="rtx-alerts-select"
              aria-label={tr('Alert source')}
              value={formSource}
              onChange={(event) => {
                const nextSource = event.target.value as AlertSource;
                updateDraft((base) => ({
                  ...base,
                  source: nextSource,
                  targetTime: nextSource === 'time' && !base.targetTime
                    ? formatDatetimeLocalInput(Date.now() + 5 * 60_000)
                    : base.targetTime,
                  error: null,
                }));
              }}
            >
              {ALERT_SOURCES.map((opt) => (
                <option key={opt.value} value={opt.value}>{tr(opt.label)}</option>
              ))}
            </select>
          </label>

          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Symbol')}</span>
            <input
              type="text"
              list="rtx-alerts-symbol-options"
              className="rtx-alerts-input rtx-alerts-input--symbol"
              aria-label={tr('Alert symbol')}
              disabled={formSource === 'time'}
              value={formSource === 'time' ? '' : formSymbol}
              onChange={(event) => {
                const nextSymbol = event.target.value.toUpperCase();
                updateDraft((base) => ({ ...base, symbol: nextSymbol, error: null }));
              }}
              placeholder={formSource === 'time' ? '—' : 'EURUSD'}
            />
            <datalist id="rtx-alerts-symbol-options">
              {availableSymbols.map((sym) => (
                <option key={sym} value={sym} />
              ))}
            </datalist>
          </label>

          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Condition')}</span>
            <select
              className="rtx-alerts-select"
              aria-label={tr('Alert condition')}
              disabled={formSource === 'time'}
              value={formCondition}
              onChange={(event) => {
                const nextCondition = event.target.value as ServerAlertCondition;
                updateDraft((base) => ({ ...base, condition: nextCondition }));
              }}
            >
              {ALERT_CONDITIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{tr(opt.label)}</option>
              ))}
            </select>
          </label>

          {formSource === 'time' ? (
            <label className="rtx-alerts-field">
              <span className="rtx-alerts-field__label">{tr('Time')}</span>
              <input
                type="datetime-local"
                step="1"
                className="rtx-alerts-input rtx-alerts-input--datetime"
                aria-label={tr('Target time')}
                value={formTargetTime}
                onChange={(event) => {
                  const nextTime = event.target.value;
                  updateDraft((base) => ({ ...base, targetTime: nextTime, error: null }));
                }}
              />
            </label>
          ) : (
            <label className="rtx-alerts-field">
              <span className="rtx-alerts-field__label">{tr('Price')}</span>
              <input
                type="number"
                step="any"
                min="0"
                className="rtx-alerts-input rtx-alerts-input--price"
                aria-label={tr('Target price')}
                value={formPrice}
                onChange={(event) => {
                  const nextPrice = event.target.value;
                  updateDraft((base) => ({ ...base, price: nextPrice }));
                }}
                placeholder="0.00000"
              />
            </label>
          )}

          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Action')}</span>
            <select
              className="rtx-alerts-select"
              aria-label={tr('Alert action')}
              value={formAction}
              onChange={(event) => {
                const nextAction = event.target.value as AlertAction;
                updateDraft((base) => ({ ...base, action: nextAction }));
              }}
            >
              {ALERT_ACTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{tr(opt.label)}</option>
              ))}
            </select>
          </label>

          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Sound')}</span>
            <select
              className="rtx-alerts-select"
              aria-label={tr('Alert sound')}
              disabled={formAction !== 'sound'}
              value={formSound}
              onChange={(event) => {
                const nextSound = event.target.value as AlertSound;
                updateDraft((base) => ({ ...base, sound: nextSound }));
              }}
            >
              {ALERT_SOUNDS.map((opt) => (
                <option key={opt.value} value={opt.value}>{tr(opt.label)}</option>
              ))}
            </select>
          </label>

          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Expiration')}</span>
            <input
              type="datetime-local"
              step="1"
              className="rtx-alerts-input rtx-alerts-input--datetime"
              aria-label={tr('Alert expiration')}
              value={formExpiration}
              onChange={(event) => {
                const nextExp = event.target.value;
                updateDraft((base) => ({ ...base, expiration: nextExp, error: null }));
              }}
            />
          </label>

          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Timeout (s)')}</span>
            <input
              type="number"
              min="0"
              step="1"
              className="rtx-alerts-input rtx-alerts-input--number"
              aria-label={tr('Alert timeout (seconds)')}
              value={formTimeoutSec}
              onChange={(event) => {
                const nextTimeout = event.target.value;
                updateDraft((base) => ({ ...base, timeoutSec: nextTimeout, error: null }));
              }}
            />
          </label>

          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Max iterations')}</span>
            <select
              className="rtx-alerts-select"
              aria-label={tr('Max iterations')}
              value={formMaxIterations}
              onChange={(event) => {
                const nextMax = event.target.value;
                updateDraft((base) => ({ ...base, maxIterations: nextMax }));
              }}
            >
              {MAX_ITERATIONS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.value === '0' ? tr(opt.label) : opt.label}</option>
              ))}
            </select>
          </label>

          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Message')}</span>
            <input
              type="text"
              maxLength={200}
              className="rtx-alerts-input rtx-alerts-input--message"
              aria-label={tr('Alert message')}
              value={formMessage}
              onChange={(event) => {
                const nextMessage = event.target.value;
                updateDraft((base) => ({ ...base, message: nextMessage }));
              }}
              placeholder={tr('Optional note')}
            />
          </label>

          <button
            type="submit"
            className="rtx-alerts-btn rtx-alerts-btn--primary"
            disabled={isReadOnly || submitting}
          >
            {editingAlertId !== null
              ? (submitting ? tr('Saving…') : tr('Save Alert'))
              : (submitting ? tr('Creating…') : tr('Create Alert'))}
          </button>

          {editingAlertId !== null ? (
            <button
              type="button"
              className="rtx-alerts-btn"
              disabled={submitting}
              onClick={() => {
                updateDraft((base) => ({
                  ...createDefaultDraftState(base.scope),
                  showCreateForm: false,
                  editingAlertId: null,
                }));
              }}
            >
              {tr('Cancel')}
            </button>
          ) : null}

          {formError ? <span className="rtx-alerts-error" role="alert">{formError}</span> : null}
        </form>
      ) : null}

      <div className="rtx-alerts-body">
        <div className="rtx-alerts-scroll scrollbar-thin scrollbar-thumb-zinc-700">
          <table className="rtx-alerts-table">
            <thead className="rtx-alerts-head" data-dock-inner-header="true">
              <tr>
                <th className="rtx-alerts-col--symbol">{tr('Symbol')}</th>
                <th className="rtx-alerts-col--source">{tr('Source')}</th>
                <th className="rtx-alerts-col--condition">{tr('Condition')}</th>
                <th className="rtx-alerts-col--price">{tr('Price')}</th>
                <th className="rtx-alerts-col--mode">{tr('Action')}</th>
                <th className="rtx-alerts-col--iterations">{tr('Iterations')}</th>
                <th className="rtx-alerts-col--time">{tr('Expiration')}</th>
                <th>{tr('Message')}</th>
                <th className="rtx-alerts-col--status">{tr('Status')}</th>
                <th className="rtx-alerts-col--time">{tr('Created')}</th>
                <th className="rtx-alerts-col--actions">{tr('Controls')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleAlerts.map((item, index) => {
                const itemSource = item.source ?? 'bid';
                const digits = item.symbol ? (readRegisteredSymbolPriceSpec(item.symbol).digits ?? 5) : 5;
                const isDeleting = deletingIds.has(item.id);
                const isExpired = !item.triggered && Boolean(item.expired);
                const isDisabled = !item.triggered && !isExpired && item.enabled === false;
                const statusClass = item.triggered
                  ? 'rtx-alerts-status--triggered'
                  : isExpired
                    ? 'rtx-alerts-status--expired'
                    : isDisabled
                      ? 'rtx-alerts-status--disabled'
                      : 'rtx-alerts-status--active';
                const statusLabel = item.triggered
                  ? tr('Triggered')
                  : isExpired
                    ? tr('Expired')
                    : isDisabled
                      ? tr('Disabled')
                      : tr('Active');
                const actionLabel = (item.action ?? 'notification') === 'sound'
                  ? `${tr('Sound')} (${tr(SOUND_LABEL[item.sound ?? 'alert'])})`
                  : tr('Notification');

                return (
                  <tr
                    key={item.id}
                    className="rtx-alerts-row"
                    data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
                    onDoubleClick={isReadOnly ? undefined : () => handleStartEdit(item)}
                    onContextMenu={(event) => handleRowContextMenu(event, item)}
                  >
                    <td className="rtx-alerts-col--symbol font-medium">{item.symbol || '—'}</td>
                    <td className="rtx-alerts-col--source">{tr(SOURCE_LABEL[itemSource])}</td>
                    <td className="rtx-alerts-col--condition">
                      {itemSource === 'time' ? tr('At') : tr(CONDITION_LABEL[item.condition])}
                    </td>
                    <td className="rtx-alerts-col--price text-right">
                      {itemSource === 'time'
                        ? formatAlertTimestamp(item.targetTimeMs ?? null)
                        : formatPrice(item.price, digits)}
                    </td>
                    <td className="rtx-alerts-col--mode" title={actionLabel}>{actionLabel}</td>
                    <td className="rtx-alerts-col--iterations">{formatIterations(item)}</td>
                    <td className="rtx-alerts-col--time">{formatAlertTimestamp(item.expiresAt ?? null)}</td>
                    <td title={item.message || undefined}>{item.message || '—'}</td>
                    <td className="rtx-alerts-col--status">
                      <span className={`rtx-alerts-status ${statusClass}`}>
                        {statusLabel}
                      </span>
                    </td>
                    <td className="rtx-alerts-col--time">
                      {formatAlertTimestamp(item.triggered ? (item.triggeredAt ?? item.createdAt) : item.createdAt)}
                    </td>
                    <td className="rtx-alerts-col--actions text-right" onDoubleClick={(event) => event.stopPropagation()}>
                      <div className="rtx-alerts-row-actions">
                        <button
                          type="button"
                          className="rtx-alerts-action-btn"
                          title={isReadOnly
                            ? tr('Read-only investor session')
                            : (item.triggered ? tr('Re-arm alert') : (isDisabled ? tr('Enable alert') : tr('Disable alert')))}
                          aria-label={`${item.triggered ? tr('Re-arm alert') : (isDisabled ? tr('Enable alert') : tr('Disable alert'))} ${item.id}`}
                          disabled={isReadOnly || isDeleting || isExpired}
                          onClick={() => handleToggleEnabled(item)}
                        >
                          {item.triggered ? (
                            <RotateCcw size={11} aria-hidden="true" />
                          ) : isDisabled ? (
                            <Play size={11} aria-hidden="true" />
                          ) : (
                            <Pause size={11} aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          className="rtx-alerts-action-btn"
                          title={isReadOnly ? tr('Read-only investor session') : tr('Edit alert')}
                          aria-label={`${tr('Edit alert')} ${item.id}`}
                          disabled={isReadOnly || isDeleting}
                          onClick={() => handleStartEdit(item)}
                        >
                          <Pencil size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="rtx-alerts-delete-btn"
                          title={isReadOnly ? tr('Read-only investor session') : undefined}
                          aria-label={`${tr('Delete alert')} ${item.id}`}
                          disabled={isReadOnly || isDeleting}
                          onClick={() => { void handleDelete(item.id); }}
                        >
                          <Icon name="trash" size="xs" />
                          <span>{tr('Delete')}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {stateMessage ? <div className="rtx-alerts-state" role="status">{stateMessage}</div> : null}
        </div>
      </div>

      <div className="rtx-alerts-summary-bar" role="group" aria-label={tr('Alerts summary')}>
        <div className="rtx-alerts-summary-bar__metrics">
          <span className="rtx-alerts-summary-bar__metric">
            <span>{tr('Total')}:</span>
            <span>{alerts.length}</span>
          </span>
          <span className="rtx-alerts-summary-bar__metric">
            <span>{tr('Active')}:</span>
            <span>{activeCount}</span>
          </span>
          <span className="rtx-alerts-summary-bar__metric">
            <span>{tr('Triggered')}:</span>
            <span>{triggeredCount}</span>
          </span>
          {expiredCount > 0 ? (
            <span className="rtx-alerts-summary-bar__metric">
              <span>{tr('Expired')}:</span>
              <span>{expiredCount}</span>
            </span>
          ) : null}
          {disabledCount > 0 ? (
            <span className="rtx-alerts-summary-bar__metric">
              <span>{tr('Disabled')}:</span>
              <span>{disabledCount}</span>
            </span>
          ) : null}
        </div>
      </div>
      {contextMenu ? (
        <ContextMenu
          items={[
            {
              label: tr('Edit Alert'),
              icon: <Pencil size={12} />,
              disabled: isReadOnly,
              action: () => handleStartEdit(contextMenu.alert),
            },
            ...(!contextMenu.alert.expired || contextMenu.alert.triggered ? [{
              label: contextMenu.alert.triggered
                ? tr('Re-arm Alert')
                : (contextMenu.alert.enabled === false ? tr('Enable Alert') : tr('Disable Alert')),
              icon: contextMenu.alert.triggered
                ? <RotateCcw size={12} />
                : (contextMenu.alert.enabled === false ? <Play size={12} /> : <Pause size={12} />),
              disabled: isReadOnly,
              action: () => handleToggleEnabled(contextMenu.alert),
            }] : []),
            { divider: true },
            {
              label: tr('Delete Alert'),
              icon: <Icon name="trash" size="xs" className="text-red-400" />,
              disabled: isReadOnly,
              action: () => { void handleDelete(contextMenu.alert.id); },
            },
          ] satisfies ContextMenuItemConfig[]}
          position={{ x: contextMenu.x, y: contextMenu.y }}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
    </div>
  );
}
