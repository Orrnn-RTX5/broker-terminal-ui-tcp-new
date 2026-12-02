import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Icon } from '../../../components/ui/Icon';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { onCommittedBrokerAccountSessionScopeChange } from '../../../services/brokerSession';
import {
  AlertsServiceError,
  createPriceAlert,
  deletePriceAlert,
  fetchPriceAlerts,
  type AlertsErrorKind,
  type ServerAlertCondition,
  type ServerPriceAlert,
} from '../../../services/alertsService';
import { readRegisteredSymbolPriceSpec } from '../../../services/dailyChangePriceModeRegistry';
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

type AlertFilter = (typeof ALERT_FILTER_TABS)[number]['id'];

const CONDITION_LABEL: Record<ServerAlertCondition, string> = {
  above: 'Above',
  below: 'Below',
  cross: 'Cross',
};

const formatAlertTimestamp = (timestampMs: number | null): string => (
  timestampMs && timestampMs > 0 ? ALERT_DATE_TIME_FORMATTER.format(new Date(timestampMs)) : '—'
);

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
  symbol: string | null;
  condition: ServerAlertCondition;
  price: string;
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
  symbol: null,
  condition: 'above',
  price: '',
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

  const currentFeed = feedState.scope === activeScope ? feedState : createEmptyFeedState(activeScope);
  const draft = draftState.scope === activeScope ? draftState : createDefaultDraftState(activeScope);
  const showCreateForm = draft.showCreateForm;
  const formSymbol = draft.symbol ?? (selectedSymbol || '');
  const formCondition = draft.condition;
  const formPrice = draft.price;
  const formMessage = draft.message;
  const formError = draft.error;
  const submitting = draft.submitting;
  const alerts = currentFeed.alerts;
  const loading = active && currentFeed.loading;
  const loaded = currentFeed.loaded;
  const errorKind = currentFeed.errorKind;
  const errorMessage = currentFeed.errorMessage;
  const deletingIds = currentFeed.deletingIds;

  // Only subscribe to tick symbol keys when visible with the create form open;
  // useShallow ignores price updates on already-present symbols.
  const tickSymbols = useAppStore(
    useShallow((state) => (
      active && showCreateForm
        ? Object.keys(state.ticks ?? {}).filter(Boolean)
        : EMPTY_SYMBOL_KEYS
    )),
  );

  const controllerRef = useRef<AbortController | null>(null);
  const activeScopeRef = useRef(activeScope);

  useEffect(() => {
    activeScopeRef.current = activeScope;
  }, [activeScope]);

  const availableSymbols = useMemo(() => {
    const names = new Set<string>();
    if (selectedSymbol) names.add(selectedSymbol);
    for (const sym of tickSymbols) {
      if (sym) names.add(sym);
    }
    return Array.from(names);
  }, [selectedSymbol, tickSymbols]);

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
    const firstTickSymbol = Object.keys(useAppStore.getState().ticks ?? {}).find(Boolean) ?? '';
    updateDraft((base) => {
      const nextOpen = !base.showCreateForm;
      if (!nextOpen) {
        return { ...base, showCreateForm: false, error: null };
      }
      const defaultSym = base.symbol || selectedSymbol || firstTickSymbol;
      let nextPrice = base.price;
      if (!nextPrice && defaultSym) {
        const tick = useAppStore.getState().ticks[defaultSym];
        const seedPrice = tick?.bid && tick.bid > 0 ? tick.bid : tick?.ask;
        if (seedPrice && Number.isFinite(seedPrice) && seedPrice > 0) {
          const digits = readRegisteredSymbolPriceSpec(defaultSym).digits ?? 5;
          nextPrice = seedPrice.toFixed(digits);
        }
      }
      return {
        ...base,
        showCreateForm: true,
        symbol: defaultSym || null,
        price: nextPrice,
        error: null,
      };
    });
  }, [selectedSymbol, updateDraft]);

  const handleCreateSubmit = useCallback(async (event: FormEvent) => {
    event.preventDefault();
    const requestScope = activeScope;
    const cleanSymbol = formSymbol.trim().toUpperCase();
    const numericPrice = Number(formPrice);
    if (!cleanSymbol) {
      updateDraft((base) => ({ ...base, error: tr('Symbol is required') }));
      return;
    }
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      updateDraft((base) => ({ ...base, error: tr('Target price must be greater than 0') }));
      return;
    }

    updateDraft((base) => ({ ...base, submitting: true, error: null }));
    try {
      const created = await createPriceAlert({
        symbol: cleanSymbol,
        condition: formCondition,
        price: numericPrice,
        message: formMessage.trim() || undefined,
      });
      if (activeScopeRef.current !== requestScope) return;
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
      setDraftState((prev) => {
        const base = prev.scope === requestScope ? prev : createDefaultDraftState(requestScope);
        return {
          ...base,
          message: '',
          showCreateForm: false,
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
  }, [activeScope, formCondition, formMessage, formPrice, formSymbol, tr, updateDraft]);

  const handleDelete = useCallback(async (id: number) => {
    const requestScope = activeScope;
    setFeedState((prev) => {
      const base = prev.scope === requestScope ? prev : createEmptyFeedState(requestScope);
      const nextDeleting = new Set(base.deletingIds);
      nextDeleting.add(id);
      return { ...base, deletingIds: nextDeleting };
    });
    try {
      await deletePriceAlert(id);
      if (activeScopeRef.current !== requestScope) return;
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
  }, [activeScope, tr]);

  const { activeCount, triggeredCount } = useMemo(() => {
    let activeTotal = 0;
    let triggeredTotal = 0;
    for (const item of alerts) {
      if (item.triggered) triggeredTotal += 1;
      else activeTotal += 1;
    }
    return { activeCount: activeTotal, triggeredCount: triggeredTotal };
  }, [alerts]);

  const visibleAlerts = useMemo(() => alerts.filter((item) => {
    if (filter === 'active') return !item.triggered;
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
          <span className="rtx-alerts-toolbar__count">
            {visibleAlerts.length} {tr('records')}
          </span>
          <button
            type="button"
            className="rtx-alerts-btn rtx-alerts-btn--primary"
            onClick={handleOpenCreate}
          >
            <Icon name="plus" size="xs" />
            <span>{showCreateForm ? tr('Cancel') : tr('New Alert')}</span>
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

      {showCreateForm ? (
        <form className="rtx-alerts-form" onSubmit={(event) => { void handleCreateSubmit(event); }}>
          <label className="rtx-alerts-field">
            <span className="rtx-alerts-field__label">{tr('Symbol')}</span>
            <input
              type="text"
              list="rtx-alerts-symbol-options"
              className="rtx-alerts-input rtx-alerts-input--symbol"
              aria-label={tr('Alert symbol')}
              value={formSymbol}
              onChange={(event) => {
                const nextSymbol = event.target.value.toUpperCase();
                updateDraft((base) => ({ ...base, symbol: nextSymbol }));
              }}
              placeholder="EURUSD"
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
            disabled={submitting}
          >
            {submitting ? tr('Creating…') : tr('Create Alert')}
          </button>

          {formError ? <span className="rtx-alerts-error" role="alert">{formError}</span> : null}
        </form>
      ) : null}

      <div className="rtx-alerts-body">
        <div className="rtx-alerts-scroll scrollbar-thin scrollbar-thumb-zinc-700">
          <table className="rtx-alerts-table">
            <thead className="rtx-alerts-head" data-dock-inner-header="true">
              <tr>
                <th className="rtx-alerts-col--symbol">{tr('Symbol')}</th>
                <th className="rtx-alerts-col--condition">{tr('Condition')}</th>
                <th className="rtx-alerts-col--price">{tr('Price')}</th>
                <th>{tr('Message')}</th>
                <th className="rtx-alerts-col--status">{tr('Status')}</th>
                <th className="rtx-alerts-col--time">{tr('Created')}</th>
                <th className="rtx-alerts-col--actions">{tr('Action')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleAlerts.map((item, index) => {
                const digits = readRegisteredSymbolPriceSpec(item.symbol).digits ?? 5;
                const isDeleting = deletingIds.has(item.id);
                return (
                  <tr
                    key={item.id}
                    className="rtx-alerts-row"
                    data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
                  >
                    <td className="rtx-alerts-col--symbol font-medium">{item.symbol}</td>
                    <td className="rtx-alerts-col--condition">{tr(CONDITION_LABEL[item.condition])}</td>
                    <td className="rtx-alerts-col--price text-right">{formatPrice(item.price, digits)}</td>
                    <td title={item.message || undefined}>{item.message || '—'}</td>
                    <td className="rtx-alerts-col--status">
                      <span className={`rtx-alerts-status ${item.triggered ? 'rtx-alerts-status--triggered' : 'rtx-alerts-status--active'}`}>
                        {item.triggered ? tr('Triggered') : tr('Active')}
                      </span>
                    </td>
                    <td className="rtx-alerts-col--time">
                      {formatAlertTimestamp(item.triggered ? (item.triggeredAt ?? item.createdAt) : item.createdAt)}
                    </td>
                    <td className="rtx-alerts-col--actions text-right">
                      <button
                        type="button"
                        className="rtx-alerts-delete-btn"
                        aria-label={`${tr('Delete alert')} ${item.id}`}
                        disabled={isDeleting}
                        onClick={() => { void handleDelete(item.id); }}
                      >
                        <Icon name="trash" size="xs" />
                        <span>{tr('Delete')}</span>
                      </button>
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
        </div>
      </div>
    </div>
  );
}
