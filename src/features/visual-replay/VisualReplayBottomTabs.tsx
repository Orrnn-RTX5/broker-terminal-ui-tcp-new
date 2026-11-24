import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  BookText,
  History,
  Layers,
  Search,
  Terminal,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import {
  REPLAY_ROW_HEIGHT,
  VisualReplayController,
  type VisualReplayDeal,
  type VisualReplayHistoryViewMode,
  type VisualReplayJournalEntry,
  type VisualReplayJournalLevel,
  type VisualReplayOperation,
  type VisualReplayOrder,
  type VisualReplayPosition,
  type VisualReplayTabId,
  type VisualReplayUiSnapshot,
} from './VisualReplayController';

export interface VisualReplayBottomTabsProps {
  controller: VisualReplayController;
  /** Optional external snapshot override (defaults to controller 10 Hz subscription). */
  snapshot?: VisualReplayUiSnapshot;
  /** Optional initial active tab. */
  initialTab?: VisualReplayTabId;
  /** Optional initial History sub-view. */
  initialHistoryView?: VisualReplayHistoryViewMode;
  /** Optional explicit scroll viewport height (px) for virtualization (useful in tests). */
  virtualViewportHeight?: number;
  /** Optional overscan row count around the visible slice. */
  overscan?: number;
  /** Optional callback when a row ticket is clicked. */
  onSelectTicket?: (ticket: number) => void;
  className?: string;
}

interface VirtualWindow {
  startIndex: number;
  endIndex: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  totalHeight: number;
}

type CombinedOrderDealItem =
  | { kind: 'order'; key: string; sortTime: number; order: VisualReplayOrder }
  | { kind: 'deal'; key: string; sortTime: number; deal: VisualReplayDeal };

const DEFAULT_VIEWPORT_HEIGHT = 240;
const DEFAULT_OVERSCAN = 8;

const JOURNAL_FILTER_LEVELS: readonly ('all' | VisualReplayJournalLevel)[] = [
  'all',
  'info',
  'trade',
  'warn',
  'error',
  'debug',
];

const HISTORY_VIEW_MODES: readonly { id: VisualReplayHistoryViewMode; label: string }[] = [
  { id: 'positions', label: 'Positions' },
  { id: 'deals', label: 'Deals' },
  { id: 'orders', label: 'Orders' },
  { id: 'orders-and-deals', label: 'Orders & Deals' },
];

export function computeReplayVirtualWindow(
  totalCount: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight = REPLAY_ROW_HEIGHT,
  overscan = DEFAULT_OVERSCAN,
): VirtualWindow {
  if (totalCount <= 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalHeight: 0,
    };
  }
  const safeRowHeight = Math.max(1, rowHeight);
  const safeViewport = Math.max(safeRowHeight, viewportHeight);
  const totalHeight = totalCount * safeRowHeight;
  const maxScrollTop = Math.max(0, totalHeight - safeViewport);
  const safeScrollTop = Math.min(maxScrollTop, Math.max(0, scrollTop));
  const rawStart = Math.floor(safeScrollTop / safeRowHeight);
  const visibleCount = Math.ceil(safeViewport / safeRowHeight);
  const startIndex = Math.max(0, rawStart - overscan);
  const endIndex = Math.min(totalCount, rawStart + visibleCount + overscan);
  const topSpacerHeight = startIndex * safeRowHeight;
  const bottomSpacerHeight = Math.max(0, (totalCount - endIndex) * safeRowHeight);

  return {
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
    totalHeight,
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatReplayCellTime(epochSecondsOrMs: number): string {
  if (!Number.isFinite(epochSecondsOrMs) || epochSecondsOrMs <= 0) {
    return '--.--.-- --:--:--';
  }
  const epochMs = epochSecondsOrMs > 1_000_000_000_000 ? epochSecondsOrMs : epochSecondsOrMs * 1000;
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) {
    return '--.--.-- --:--:--';
  }
  const year = d.getUTCFullYear();
  const month = pad2(d.getUTCMonth() + 1);
  const day = pad2(d.getUTCDate());
  const hours = pad2(d.getUTCHours());
  const mins = pad2(d.getUTCMinutes());
  const secs = pad2(d.getUTCSeconds());
  return `${year}.${month}.${day} ${hours}:${mins}:${secs}`;
}

function formatPrice(value: number | undefined, digits = 5): string {
  if (value === undefined || !Number.isFinite(value) || value === 0) {
    return value === 0 ? '0.00000'.slice(0, digits > 0 ? digits + 2 : 1) : '-';
  }
  const safeDigits = Math.max(0, Math.min(8, Math.trunc(digits)));
  return value.toFixed(safeDigits);
}

function formatOptionalLevel(value: number | undefined, digits = 5): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return '-';
  }
  return value.toFixed(Math.max(0, Math.min(8, Math.trunc(digits))));
}

function formatVolume(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) {
    return '0.00';
  }
  return value.toFixed(2);
}

function formatMoney(value: number | undefined, currencyDigits = 2): string {
  if (value === undefined || !Number.isFinite(value)) {
    return '0.00';
  }
  const digits = Math.max(0, Math.min(4, Math.trunc(currencyDigits)));
  const absFormatted = Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return value < 0 ? `-${absFormatted}` : absFormatted;
}

function pnlClassName(value: number): string {
  if (value > 0) return 'text-profit';
  if (value < 0) return 'text-loss';
  return 'text-[var(--text-secondary)]';
}

function levelBadgeColorVar(level: VisualReplayJournalLevel): string {
  switch (level) {
    case 'trade':
      return 'var(--color-profit)';
    case 'warn':
      return 'var(--color-warning)';
    case 'error':
      return 'var(--color-loss)';
    case 'debug':
      return 'var(--text-tertiary)';
    case 'info':
    default:
      return 'var(--color-info)';
  }
}

function operationStatusColorVar(status: VisualReplayOperation['status']): string {
  switch (status) {
    case 'ok':
      return 'var(--color-profit)';
    case 'rejected':
      return 'var(--color-loss)';
    case 'requote':
    case 'warning':
    default:
      return 'var(--color-warning)';
  }
}

export const VisualReplayBottomTabs: React.FC<VisualReplayBottomTabsProps> = ({
  controller,
  snapshot: externalSnapshot,
  initialTab = 'trade',
  initialHistoryView = 'deals',
  virtualViewportHeight,
  overscan = DEFAULT_OVERSCAN,
  onSelectTicket,
  className = '',
}) => {
  const t = useUiTranslation();

  const [subscribedSnapshot, setSubscribedSnapshot] = useState<VisualReplayUiSnapshot>(() =>
    controller.getUiSnapshot(),
  );

  useEffect(() => {
    if (externalSnapshot) {
      return undefined;
    }
    setSubscribedSnapshot(controller.getUiSnapshot());
    return controller.subscribeThrottledState((next) => {
      setSubscribedSnapshot(next);
    });
  }, [controller, externalSnapshot]);

  const snapshot = externalSnapshot ?? subscribedSnapshot;

  const [activeTab, setActiveTab] = useState<VisualReplayTabId>(initialTab);
  const [historyView, setHistoryView] = useState<VisualReplayHistoryViewMode>(initialHistoryView);
  const [selectedTicket, setSelectedTicket] = useState<number | null>(null);
  const [journalLevelFilter, setJournalLevelFilter] = useState<'all' | VisualReplayJournalLevel>(
    'all',
  );
  const [journalSearch, setJournalSearch] = useState('');
  const [journalAutoScroll, setJournalAutoScroll] = useState(true);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [measuredHeight, setMeasuredHeight] = useState(DEFAULT_VIEWPORT_HEIGHT);

  useEffect(() => {
    if (virtualViewportHeight !== undefined) {
      return undefined;
    }
    const el = scrollRef.current;
    if (!el) {
      return undefined;
    }
    const updateHeight = () => {
      if (el.clientHeight > 0) {
        setMeasuredHeight(el.clientHeight);
      }
    };
    updateHeight();
    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      updateHeight();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeTab, historyView, virtualViewportHeight]);

  const effectiveViewportHeight = virtualViewportHeight ?? measuredHeight;

  const handleSelectTab = useCallback((nextTab: VisualReplayTabId) => {
    setActiveTab(nextTab);
    setScrollTop(0);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, []);

  const handleSelectHistoryView = useCallback((nextView: VisualReplayHistoryViewMode) => {
    setHistoryView(nextView);
    setScrollTop(0);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, []);

  const handleRowSelect = useCallback(
    (ticket: number) => {
      setSelectedTicket(ticket);
      onSelectTicket?.(ticket);
    },
    [onSelectTicket],
  );

  // Combined Orders & Deals list when viewing 'orders-and-deals'.
  const combinedOrdersAndDeals = useMemo<readonly CombinedOrderDealItem[]>(() => {
    if (activeTab !== 'history' || historyView !== 'orders-and-deals') {
      return [];
    }
    const items: CombinedOrderDealItem[] = [];
    for (let i = 0; i < snapshot.orders.length; i += 1) {
      const order = snapshot.orders[i];
      items.push({
        kind: 'order',
        key: `o-${order.ticket}-${i}`,
        sortTime: order.closeTime ?? order.openTime,
        order,
      });
    }
    for (let i = 0; i < snapshot.deals.length; i += 1) {
      const deal = snapshot.deals[i];
      items.push({
        kind: 'deal',
        key: `d-${deal.ticket}-${i}`,
        sortTime: deal.time,
        deal,
      });
    }
    items.sort((a, b) => a.sortTime - b.sortTime);
    return items;
  }, [activeTab, historyView, snapshot.deals, snapshot.orders]);

  // History summary aggregates.
  const historySummary = useMemo(() => {
    let grossProfit = 0;
    let commission = 0;
    let swap = 0;
    for (let i = 0; i < snapshot.deals.length; i += 1) {
      const d = snapshot.deals[i];
      grossProfit += d.profit;
      commission += d.commission;
      swap += d.swap;
    }
    const netProfit = grossProfit + commission + swap;
    return {
      grossProfit,
      commission,
      swap,
      netProfit,
      dealsCount: snapshot.deals.length,
      ordersCount: snapshot.orders.length,
      positionsCount: snapshot.closedPositions.length,
    };
  }, [snapshot.closedPositions.length, snapshot.deals, snapshot.orders.length]);

  // Journal filtering (reads the 50k ring without cloning when unfiltered).
  const journalRing = controller.getJournalRing();
  const trimmedSearch = journalSearch.trim().toLowerCase();
  const isJournalFiltered = journalLevelFilter !== 'all' || trimmedSearch.length > 0;

  const filteredJournalEntries = useMemo<readonly VisualReplayJournalEntry[] | null>(() => {
    // Include snapshot.journalVersion + journalCount as reactive dependencies.
    void snapshot.journalVersion;
    void snapshot.journalCount;
    if (activeTab !== 'journal' || !isJournalFiltered) {
      return null;
    }
    const len = journalRing.length;
    const matched: VisualReplayJournalEntry[] = [];
    for (let i = 0; i < len; i += 1) {
      const entry = journalRing.at(i);
      if (!entry) continue;
      if (journalLevelFilter !== 'all' && entry.level !== journalLevelFilter) {
        continue;
      }
      if (trimmedSearch.length > 0) {
        const hay = `${entry.source} ${entry.message} ${entry.level}`.toLowerCase();
        if (!hay.includes(trimmedSearch)) {
          continue;
        }
      }
      matched.push(entry);
    }
    return matched;
  }, [
    activeTab,
    isJournalFiltered,
    journalLevelFilter,
    journalRing,
    snapshot.journalCount,
    snapshot.journalVersion,
    trimmedSearch,
  ]);

  const journalTotalCount = isJournalFiltered
    ? (filteredJournalEntries?.length ?? 0)
    : snapshot.journalCount;

  // Auto-scroll journal when enabled and new rows arrive.
  useEffect(() => {
    if (activeTab !== 'journal' || !journalAutoScroll) {
      return;
    }
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    const maxScrollTop = Math.max(
      0,
      journalTotalCount * REPLAY_ROW_HEIGHT - effectiveViewportHeight,
    );
    el.scrollTop = maxScrollTop;
    setScrollTop(maxScrollTop);
  }, [activeTab, effectiveViewportHeight, journalAutoScroll, journalTotalCount]);

  // Compute total row count for the active tab & virtual window.
  const activeTotalRows = useMemo(() => {
    if (activeTab === 'trade') {
      return snapshot.positions.length;
    }
    if (activeTab === 'operations') {
      return snapshot.operations.length;
    }
    if (activeTab === 'journal') {
      return journalTotalCount;
    }
    switch (historyView) {
      case 'positions':
        return snapshot.closedPositions.length;
      case 'deals':
        return snapshot.deals.length;
      case 'orders':
        return snapshot.orders.length;
      case 'orders-and-deals':
        return combinedOrdersAndDeals.length;
      default:
        return 0;
    }
  }, [
    activeTab,
    combinedOrdersAndDeals.length,
    historyView,
    journalTotalCount,
    snapshot.closedPositions.length,
    snapshot.deals.length,
    snapshot.operations.length,
    snapshot.orders.length,
    snapshot.positions.length,
  ]);

  const virtualWindow = useMemo(
    () =>
      computeReplayVirtualWindow(
        activeTotalRows,
        scrollTop,
        effectiveViewportHeight,
        REPLAY_ROW_HEIGHT,
        overscan,
      ),
    [activeTotalRows, effectiveViewportHeight, overscan, scrollTop],
  );

  // Extract ONLY the visible slice for each tab.
  const visiblePositions = useMemo(() => {
    if (activeTab !== 'trade') return [] as readonly VisualReplayPosition[];
    return snapshot.positions.slice(virtualWindow.startIndex, virtualWindow.endIndex);
  }, [activeTab, snapshot.positions, virtualWindow.endIndex, virtualWindow.startIndex]);

  const visibleClosedPositions = useMemo(() => {
    if (activeTab !== 'history' || historyView !== 'positions') {
      return [] as readonly VisualReplayPosition[];
    }
    return snapshot.closedPositions.slice(virtualWindow.startIndex, virtualWindow.endIndex);
  }, [
    activeTab,
    historyView,
    snapshot.closedPositions,
    virtualWindow.endIndex,
    virtualWindow.startIndex,
  ]);

  const visibleDeals = useMemo(() => {
    if (activeTab !== 'history' || historyView !== 'deals') {
      return [] as readonly VisualReplayDeal[];
    }
    return snapshot.deals.slice(virtualWindow.startIndex, virtualWindow.endIndex);
  }, [activeTab, historyView, snapshot.deals, virtualWindow.endIndex, virtualWindow.startIndex]);

  const visibleOrders = useMemo(() => {
    if (activeTab !== 'history' || historyView !== 'orders') {
      return [] as readonly VisualReplayOrder[];
    }
    return snapshot.orders.slice(virtualWindow.startIndex, virtualWindow.endIndex);
  }, [activeTab, historyView, snapshot.orders, virtualWindow.endIndex, virtualWindow.startIndex]);

  const visibleCombined = useMemo(() => {
    if (activeTab !== 'history' || historyView !== 'orders-and-deals') {
      return [] as readonly CombinedOrderDealItem[];
    }
    return combinedOrdersAndDeals.slice(virtualWindow.startIndex, virtualWindow.endIndex);
  }, [
    activeTab,
    combinedOrdersAndDeals,
    historyView,
    virtualWindow.endIndex,
    virtualWindow.startIndex,
  ]);

  const visibleOperations = useMemo(() => {
    if (activeTab !== 'operations') return [] as readonly VisualReplayOperation[];
    return snapshot.operations.slice(virtualWindow.startIndex, virtualWindow.endIndex);
  }, [activeTab, snapshot.operations, virtualWindow.endIndex, virtualWindow.startIndex]);

  const visibleJournalRows = useMemo<readonly VisualReplayJournalEntry[]>(() => {
    void snapshot.journalVersion;
    void snapshot.journalCount;
    if (activeTab !== 'journal') return [];
    if (isJournalFiltered && filteredJournalEntries) {
      return filteredJournalEntries.slice(virtualWindow.startIndex, virtualWindow.endIndex);
    }
    return journalRing.slice(virtualWindow.startIndex, virtualWindow.endIndex);
  }, [
    activeTab,
    filteredJournalEntries,
    isJournalFiltered,
    journalRing,
    snapshot.journalCount,
    snapshot.journalVersion,
    virtualWindow.endIndex,
    virtualWindow.startIndex,
  ]);

  const currencyDigits = snapshot.account.currencyDigits ?? 2;
  const currency = snapshot.account.currency || 'USD';

  const handleScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const nextTop = event.currentTarget.scrollTop;
    setScrollTop(nextTop);
  }, []);

  const tabsMeta: readonly {
    id: VisualReplayTabId;
    label: string;
    count: number;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'trade',
      label: t('Trade'),
      count: snapshot.positions.length,
      icon: <TrendingUp className="w-3.5 h-3.5" aria-hidden="true" />,
    },
    {
      id: 'history',
      label: t('History'),
      count: snapshot.deals.length,
      icon: <History className="w-3.5 h-3.5" aria-hidden="true" />,
    },
    {
      id: 'operations',
      label: t('Operations'),
      count: snapshot.operations.length,
      icon: <Activity className="w-3.5 h-3.5" aria-hidden="true" />,
    },
    {
      id: 'journal',
      label: t('Journal'),
      count: journalTotalCount,
      icon: <BookText className="w-3.5 h-3.5" aria-hidden="true" />,
    },
  ];

  return (
    <section
      data-testid="visual-replay-bottom-tabs"
      aria-label={t('Visual Replay Bottom Tabs')}
      className={`rtx-trade-tab flex flex-col w-full h-full min-h-0 bg-[var(--bg-primary)] text-[var(--text-primary)] border-t border-[var(--border-primary)] ${className}`}
    >
      {/* Primary Replay Bottom Tab Header + 10Hz Rate Indicator */}
      <div
        role="tablist"
        aria-label={t('Replay Views')}
        className="rtx-trade-view-bar flex items-center justify-between gap-2 px-2.5 py-1 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)] select-none"
      >
        <div className="flex items-center gap-1">
          {tabsMeta.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-testid={`replay-tab-${tab.id}`}
                aria-selected={isActive}
                onClick={() => handleSelectTab(tab.id)}
                className={`rtx-trade-subtab-btn inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium transition-colors rounded-[var(--radius-sm)] ${
                  isActive
                    ? 'is-active bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] border border-transparent'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
                <span className="px-1 py-0.25 text-[10px] font-[var(--font-mono)] tabular-nums rounded-[var(--radius-sm)] bg-[var(--bg-tertiary)] text-[var(--text-secondary)]">
                  {tab.count.toLocaleString()}
                </span>
              </button>
            );
          })}
        </div>

        {/* Account Balance/Equity Quick Pill */}
        <div
          data-testid="replay-account-summary"
          className="hidden md:flex items-center gap-3 text-[11px] font-[var(--font-mono)] tabular-nums text-[var(--text-secondary)]"
        >
          <span>
            {t('Balance')}:{' '}
            <strong className="text-[var(--text-primary)]">
              {formatMoney(snapshot.account.balance, currencyDigits)} {currency}
            </strong>
          </span>
          <span>
            {t('Equity')}:{' '}
            <strong className="text-[var(--text-primary)]">
              {formatMoney(snapshot.account.equity, currencyDigits)} {currency}
            </strong>
          </span>
          <span>
            {t('Margin')}:{' '}
            <strong className="text-[var(--text-primary)]">
              {formatMoney(snapshot.account.margin, currencyDigits)}
            </strong>
          </span>
          <span>
            {t('Free')}:{' '}
            <strong className="text-[var(--text-primary)]">
              {formatMoney(snapshot.account.freeMargin, currencyDigits)}
            </strong>
          </span>
          <span>
            {t('P/L')}:{' '}
            <strong className={pnlClassName(snapshot.account.floatingPnL)}>
              {snapshot.account.floatingPnL >= 0 ? '+' : ''}
              {formatMoney(snapshot.account.floatingPnL, currencyDigits)}
            </strong>
          </span>
        </div>
      </div>

      {/* Contextual Sub-Bar for History or Journal */}
      {activeTab === 'history' && (
        <div
          data-testid="replay-history-subbar"
          className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1 bg-[var(--bg-secondary)] border-b border-[var(--border-secondary)] text-xs"
        >
          <div className="flex items-center gap-1" role="group" aria-label={t('History View Mode')}>
            <Layers className="w-3.5 h-3.5 text-[var(--text-tertiary)] mr-1" aria-hidden="true" />
            {HISTORY_VIEW_MODES.map((mode) => {
              const selected = historyView === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  data-testid={`replay-history-mode-${mode.id}`}
                  aria-pressed={selected}
                  onClick={() => handleSelectHistoryView(mode.id)}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded-[var(--radius-sm)] transition-colors ${
                    selected
                      ? 'bg-[var(--color-primary)] text-[var(--text-inverse)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)]'
                  }`}
                >
                  {t(mode.label)}
                </button>
              );
            })}
          </div>

          <div className="rtx-history-summary-bar flex items-center gap-3 text-[11px] font-[var(--font-mono)] tabular-nums text-[var(--text-secondary)]">
            <span className="rtx-history-summary-row">
              {t('Deals')}: <strong className="text-[var(--text-primary)]">{historySummary.dealsCount}</strong>
            </span>
            <span className="rtx-history-summary-row">
              {t('Profit')}:{' '}
              <strong className={pnlClassName(historySummary.grossProfit)}>
                {formatMoney(historySummary.grossProfit, currencyDigits)}
              </strong>
            </span>
            <span className="rtx-history-summary-row">
              {t('Swap')}:{' '}
              <strong className={pnlClassName(historySummary.swap)}>
                {formatMoney(historySummary.swap, currencyDigits)}
              </strong>
            </span>
            <span className="rtx-history-summary-row">
              {t('Comm')}:{' '}
              <strong className={pnlClassName(historySummary.commission)}>
                {formatMoney(historySummary.commission, currencyDigits)}
              </strong>
            </span>
            <span className="rtx-history-summary-row">
              {t('Net')}:{' '}
              <strong className={pnlClassName(historySummary.netProfit)}>
                {formatMoney(historySummary.netProfit, currencyDigits)} {currency}
              </strong>
            </span>
          </div>
        </div>
      )}

      {activeTab === 'journal' && (
        <div
          data-testid="replay-journal-toolbar"
          className="rtx-journal-toolbar flex flex-wrap items-center justify-between gap-2 px-2.5 py-1 bg-[var(--bg-secondary)] border-b border-[var(--border-secondary)] text-xs"
        >
          <div className="flex items-center gap-1">
            <Terminal className="w-3.5 h-3.5 text-[var(--text-tertiary)] mr-1" aria-hidden="true" />
            {JOURNAL_FILTER_LEVELS.map((lvl) => {
              const selected = journalLevelFilter === lvl;
              return (
                <button
                  key={lvl}
                  type="button"
                  data-testid={`replay-journal-level-${lvl}`}
                  aria-pressed={selected}
                  onClick={() => setJournalLevelFilter(lvl)}
                  className={`px-2 py-0.5 text-[11px] uppercase rounded-[var(--radius-sm)] transition-colors ${
                    selected
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] border border-transparent'
                  }`}
                >
                  {lvl}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-primary)] border border-[var(--border-primary)]">
              <Search className="w-3 h-3 text-[var(--text-tertiary)]" aria-hidden="true" />
              <input
                type="text"
                data-testid="replay-journal-search"
                value={journalSearch}
                onChange={(e) => setJournalSearch(e.target.value)}
                placeholder={t('Filter replay log...')}
                aria-label={t('Filter replay log')}
                className="w-36 bg-transparent text-[11px] text-[var(--text-primary)] focus:outline-none"
              />
            </label>

            <button
              type="button"
              data-testid="replay-journal-autoscroll"
              aria-pressed={journalAutoScroll}
              onClick={() => setJournalAutoScroll((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-[var(--radius-sm)] border ${
                journalAutoScroll
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border-[var(--border-primary)]'
                  : 'bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border-[var(--border-secondary)]'
              }`}
              title={t('Auto-scroll to latest replay log')}
            >
              <ArrowDownToLine className="w-3 h-3" aria-hidden="true" />
              <span>{t('Auto')}</span>
            </button>

            <span
              data-testid="replay-journal-ring-stats"
              className="text-[11px] font-[var(--font-mono)] tabular-nums text-[var(--text-tertiary)]"
            >
              {journalTotalCount.toLocaleString()} / {journalRing.maxCapacity.toLocaleString()} (
              {journalRing.totalWritten.toLocaleString()} total)
            </span>
          </div>
        </div>
      )}

      {/* Virtualized Scroll Viewport */}
      <div
        ref={scrollRef}
        data-testid="replay-virtual-scroll"
        onScroll={handleScroll}
        className="rtx-trade-scroll flex-1 min-h-0 overflow-auto bg-[var(--bg-primary)]"
      >
        {activeTab === 'trade' && (
          <table className="rtx-trade-table w-full border-collapse text-xs">
            <thead className="rtx-trade-table__head sticky top-0 z-10 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)] text-[var(--text-secondary)]">
              <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                <th className="px-2 text-left font-medium">{t('Ticket')}</th>
                <th className="px-2 text-left font-medium">{t('Symbol')}</th>
                <th className="px-2 text-left font-medium">{t('Time')}</th>
                <th className="px-2 text-left font-medium">{t('Type')}</th>
                <th className="px-2 text-right font-medium">{t('Volume')}</th>
                <th className="px-2 text-right font-medium">{t('Price')}</th>
                <th className="px-2 text-right font-medium">{t('S/L')}</th>
                <th className="px-2 text-right font-medium">{t('T/P')}</th>
                <th className="px-2 text-right font-medium">{t('Market')}</th>
                <th className="px-2 text-right font-medium">{t('Swap')}</th>
                <th className="px-2 text-right font-medium">{t('Profit')}</th>
              </tr>
            </thead>
            <tbody>
              {virtualWindow.topSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.topSpacerHeight}px` }}>
                  <td colSpan={11} />
                </tr>
              )}

              {visiblePositions.length === 0 ? (
                <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                  <td colSpan={11} className="px-3 text-center text-[var(--text-tertiary)]">
                    {t('No open backtest positions at current replay tick')}
                  </td>
                </tr>
              ) : (
                visiblePositions.map((pos) => {
                  const isBuy = pos.side === 'BUY';
                  const digits = pos.digits ?? 5;
                  const isSelected = selectedTicket === pos.ticket;
                  return (
                    <tr
                      key={`pos-${pos.ticket}`}
                      data-testid={`replay-trade-row-${pos.ticket}`}
                      onClick={() => handleRowSelect(pos.ticket)}
                      style={{ height: `${REPLAY_ROW_HEIGHT}px` }}
                      className={`rtx-trade-row h-[30px] border-b border-[var(--border-tertiary)] cursor-pointer font-[var(--font-mono)] tabular-nums ${
                        isSelected ? 'rtx-trade-row--selected bg-[var(--bg-elevated)]' : ''
                      }`}
                    >
                      <td className="px-2">{pos.ticket}</td>
                      <td className="px-2 font-semibold">{pos.symbol}</td>
                      <td className="px-2 text-[var(--text-secondary)]">
                        {formatReplayCellTime(pos.openTime)}
                      </td>
                      <td className="px-2">
                        <span
                          className={`inline-flex items-center gap-1 font-medium ${
                            isBuy ? 'text-profit' : 'text-loss'
                          }`}
                        >
                          {isBuy ? (
                            <TrendingUp className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <TrendingDown className="w-3 h-3" aria-hidden="true" />
                          )}
                          {pos.side}
                        </span>
                      </td>
                      <td className="px-2 text-right">{formatVolume(pos.volume)}</td>
                      <td className="px-2 text-right">{formatPrice(pos.openPrice, digits)}</td>
                      <td className="px-2 text-right text-[var(--text-secondary)]">
                        {formatOptionalLevel(pos.sl, digits)}
                      </td>
                      <td className="px-2 text-right text-[var(--text-secondary)]">
                        {formatOptionalLevel(pos.tp, digits)}
                      </td>
                      <td className="px-2 text-right">{formatPrice(pos.currentPrice, digits)}</td>
                      <td className="px-2 text-right">{formatMoney(pos.swap, currencyDigits)}</td>
                      <td className={`px-2 text-right font-semibold ${pnlClassName(pos.profit)}`}>
                        {formatMoney(pos.profit, currencyDigits)}
                      </td>
                    </tr>
                  );
                })
              )}

              {virtualWindow.bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.bottomSpacerHeight}px` }}>
                  <td colSpan={11} />
                </tr>
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'history' && historyView === 'positions' && (
          <table className="rtx-history-table rtx-trade-table w-full border-collapse text-xs">
            <thead className="rtx-trade-table__head sticky top-0 z-10 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)] text-[var(--text-secondary)]">
              <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                <th className="px-2 text-left font-medium">{t('Time')}</th>
                <th className="px-2 text-left font-medium">{t('Position')}</th>
                <th className="px-2 text-left font-medium">{t('Symbol')}</th>
                <th className="px-2 text-left font-medium">{t('Type')}</th>
                <th className="px-2 text-right font-medium">{t('Volume')}</th>
                <th className="px-2 text-right font-medium">{t('Open')}</th>
                <th className="px-2 text-right font-medium">{t('Close')}</th>
                <th className="px-2 text-right font-medium">{t('Comm')}</th>
                <th className="px-2 text-right font-medium">{t('Swap')}</th>
                <th className="px-2 text-right font-medium">{t('Profit')}</th>
              </tr>
            </thead>
            <tbody>
              {virtualWindow.topSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.topSpacerHeight}px` }}>
                  <td colSpan={10} />
                </tr>
              )}

              {visibleClosedPositions.length === 0 ? (
                <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                  <td colSpan={10} className="px-3 text-center text-[var(--text-tertiary)]">
                    {t('No closed replay positions yet')}
                  </td>
                </tr>
              ) : (
                visibleClosedPositions.map((pos) => {
                  const digits = pos.digits ?? 5;
                  return (
                    <tr
                      key={`closed-pos-${pos.ticket}`}
                      data-testid={`replay-history-row-pos-${pos.ticket}`}
                      onClick={() => handleRowSelect(pos.ticket)}
                      style={{ height: `${REPLAY_ROW_HEIGHT}px` }}
                      className="rtx-trade-row h-[30px] border-b border-[var(--border-tertiary)] cursor-pointer font-[var(--font-mono)] tabular-nums"
                    >
                      <td className="px-2 text-[var(--text-secondary)]">
                        {formatReplayCellTime(pos.openTime)}
                      </td>
                      <td className="px-2">{pos.ticket}</td>
                      <td className="px-2 font-semibold">{pos.symbol}</td>
                      <td className={`px-2 ${pos.side === 'BUY' ? 'text-profit' : 'text-loss'}`}>
                        {pos.side}
                      </td>
                      <td className="px-2 text-right">{formatVolume(pos.volume)}</td>
                      <td className="px-2 text-right">{formatPrice(pos.openPrice, digits)}</td>
                      <td className="px-2 text-right">{formatPrice(pos.currentPrice, digits)}</td>
                      <td className="px-2 text-right">
                        {formatMoney(pos.commission, currencyDigits)}
                      </td>
                      <td className="px-2 text-right">{formatMoney(pos.swap, currencyDigits)}</td>
                      <td className={`px-2 text-right font-semibold ${pnlClassName(pos.profit)}`}>
                        {formatMoney(pos.profit, currencyDigits)}
                      </td>
                    </tr>
                  );
                })
              )}

              {virtualWindow.bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.bottomSpacerHeight}px` }}>
                  <td colSpan={10} />
                </tr>
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'history' && historyView === 'deals' && (
          <table className="rtx-history-table rtx-trade-table w-full border-collapse text-xs">
            <thead className="rtx-trade-table__head sticky top-0 z-10 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)] text-[var(--text-secondary)]">
              <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                <th className="px-2 text-left font-medium">{t('Time')}</th>
                <th className="px-2 text-left font-medium">{t('Deal')}</th>
                <th className="px-2 text-left font-medium">{t('Symbol')}</th>
                <th className="px-2 text-left font-medium">{t('Type')}</th>
                <th className="px-2 text-left font-medium">{t('Direction')}</th>
                <th className="px-2 text-right font-medium">{t('Volume')}</th>
                <th className="px-2 text-right font-medium">{t('Price')}</th>
                <th className="px-2 text-right font-medium">{t('Comm')}</th>
                <th className="px-2 text-right font-medium">{t('Swap')}</th>
                <th className="px-2 text-right font-medium">{t('Profit')}</th>
                <th className="px-2 text-left font-medium">{t('Comment')}</th>
              </tr>
            </thead>
            <tbody>
              {virtualWindow.topSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.topSpacerHeight}px` }}>
                  <td colSpan={11} />
                </tr>
              )}

              {visibleDeals.length === 0 ? (
                <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                  <td colSpan={11} className="px-3 text-center text-[var(--text-tertiary)]">
                    {t('No replay deals recorded yet')}
                  </td>
                </tr>
              ) : (
                visibleDeals.map((deal) => {
                  const digits = deal.digits ?? 5;
                  const typeClass =
                    deal.type === 'buy'
                      ? 'text-profit'
                      : deal.type === 'sell'
                        ? 'text-loss'
                        : 'text-[var(--text-secondary)]';
                  return (
                    <tr
                      key={`deal-${deal.ticket}`}
                      data-testid={`replay-history-row-deal-${deal.ticket}`}
                      onClick={() => handleRowSelect(deal.ticket)}
                      style={{ height: `${REPLAY_ROW_HEIGHT}px` }}
                      className="rtx-trade-row h-[30px] border-b border-[var(--border-tertiary)] cursor-pointer font-[var(--font-mono)] tabular-nums"
                    >
                      <td className="px-2 text-[var(--text-secondary)]">
                        {formatReplayCellTime(deal.time)}
                      </td>
                      <td className="px-2">{deal.ticket}</td>
                      <td className="px-2 font-semibold">{deal.symbol}</td>
                      <td className={`px-2 uppercase ${typeClass}`}>{deal.type}</td>
                      <td className="px-2 text-[var(--text-secondary)]">{deal.direction}</td>
                      <td className="px-2 text-right">{formatVolume(deal.volume)}</td>
                      <td className="px-2 text-right">{formatPrice(deal.price, digits)}</td>
                      <td className="px-2 text-right">
                        {formatMoney(deal.commission, currencyDigits)}
                      </td>
                      <td className="px-2 text-right">{formatMoney(deal.swap, currencyDigits)}</td>
                      <td className={`px-2 text-right font-semibold ${pnlClassName(deal.profit)}`}>
                        {formatMoney(deal.profit, currencyDigits)}
                      </td>
                      <td className="px-2 text-[var(--text-secondary)] truncate max-w-[180px]">
                        {deal.comment ?? ''}
                      </td>
                    </tr>
                  );
                })
              )}

              {virtualWindow.bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.bottomSpacerHeight}px` }}>
                  <td colSpan={11} />
                </tr>
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'history' && historyView === 'orders' && (
          <table className="rtx-history-table rtx-trade-table w-full border-collapse text-xs">
            <thead className="rtx-trade-table__head sticky top-0 z-10 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)] text-[var(--text-secondary)]">
              <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                <th className="px-2 text-left font-medium">{t('Time')}</th>
                <th className="px-2 text-left font-medium">{t('Order')}</th>
                <th className="px-2 text-left font-medium">{t('Symbol')}</th>
                <th className="px-2 text-left font-medium">{t('Type')}</th>
                <th className="px-2 text-right font-medium">{t('Volume')}</th>
                <th className="px-2 text-right font-medium">{t('Price')}</th>
                <th className="px-2 text-right font-medium">{t('S/L')}</th>
                <th className="px-2 text-right font-medium">{t('T/P')}</th>
                <th className="px-2 text-left font-medium">{t('State')}</th>
                <th className="px-2 text-left font-medium">{t('Comment')}</th>
              </tr>
            </thead>
            <tbody>
              {virtualWindow.topSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.topSpacerHeight}px` }}>
                  <td colSpan={10} />
                </tr>
              )}

              {visibleOrders.length === 0 ? (
                <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                  <td colSpan={10} className="px-3 text-center text-[var(--text-tertiary)]">
                    {t('No replay orders recorded yet')}
                  </td>
                </tr>
              ) : (
                visibleOrders.map((order) => {
                  const digits = order.digits ?? 5;
                  return (
                    <tr
                      key={`order-${order.ticket}`}
                      data-testid={`replay-history-row-order-${order.ticket}`}
                      onClick={() => handleRowSelect(order.ticket)}
                      style={{ height: `${REPLAY_ROW_HEIGHT}px` }}
                      className="rtx-trade-row h-[30px] border-b border-[var(--border-tertiary)] cursor-pointer font-[var(--font-mono)] tabular-nums"
                    >
                      <td className="px-2 text-[var(--text-secondary)]">
                        {formatReplayCellTime(order.openTime)}
                      </td>
                      <td className="px-2">{order.ticket}</td>
                      <td className="px-2 font-semibold">{order.symbol}</td>
                      <td className="px-2 uppercase">{order.type}</td>
                      <td className="px-2 text-right">
                        {formatVolume(order.volumeFilled)} / {formatVolume(order.volumeRequested)}
                      </td>
                      <td className="px-2 text-right">{formatPrice(order.price, digits)}</td>
                      <td className="px-2 text-right text-[var(--text-secondary)]">
                        {formatOptionalLevel(order.sl, digits)}
                      </td>
                      <td className="px-2 text-right text-[var(--text-secondary)]">
                        {formatOptionalLevel(order.tp, digits)}
                      </td>
                      <td className="px-2 uppercase text-[var(--text-secondary)]">{order.state}</td>
                      <td className="px-2 text-[var(--text-secondary)] truncate max-w-[160px]">
                        {order.comment ?? ''}
                      </td>
                    </tr>
                  );
                })
              )}

              {virtualWindow.bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.bottomSpacerHeight}px` }}>
                  <td colSpan={10} />
                </tr>
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'history' && historyView === 'orders-and-deals' && (
          <table className="rtx-history-table rtx-trade-table w-full border-collapse text-xs">
            <thead className="rtx-trade-table__head sticky top-0 z-10 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)] text-[var(--text-secondary)]">
              <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                <th className="px-2 text-left font-medium">{t('Kind')}</th>
                <th className="px-2 text-left font-medium">{t('Time')}</th>
                <th className="px-2 text-left font-medium">{t('Ticket')}</th>
                <th className="px-2 text-left font-medium">{t('Symbol')}</th>
                <th className="px-2 text-left font-medium">{t('Type')}</th>
                <th className="px-2 text-right font-medium">{t('Volume')}</th>
                <th className="px-2 text-right font-medium">{t('Price')}</th>
                <th className="px-2 text-right font-medium">{t('Profit')}</th>
                <th className="px-2 text-left font-medium">{t('State / Dir')}</th>
              </tr>
            </thead>
            <tbody>
              {virtualWindow.topSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.topSpacerHeight}px` }}>
                  <td colSpan={9} />
                </tr>
              )}

              {visibleCombined.length === 0 ? (
                <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                  <td colSpan={9} className="px-3 text-center text-[var(--text-tertiary)]">
                    {t('No replay orders or deals yet')}
                  </td>
                </tr>
              ) : (
                visibleCombined.map((item) => {
                  if (item.kind === 'order') {
                    const o = item.order;
                    return (
                      <tr
                        key={item.key}
                        data-testid={`replay-history-combined-order-${o.ticket}`}
                        onClick={() => handleRowSelect(o.ticket)}
                        style={{ height: `${REPLAY_ROW_HEIGHT}px` }}
                        className="rtx-trade-row h-[30px] border-b border-[var(--border-tertiary)] cursor-pointer font-[var(--font-mono)] tabular-nums"
                      >
                        <td className="px-2 text-[var(--color-info)] uppercase">ORDER</td>
                        <td className="px-2 text-[var(--text-secondary)]">
                          {formatReplayCellTime(item.sortTime)}
                        </td>
                        <td className="px-2">{o.ticket}</td>
                        <td className="px-2 font-semibold">{o.symbol}</td>
                        <td className="px-2 uppercase">{o.type}</td>
                        <td className="px-2 text-right">{formatVolume(o.volumeRequested)}</td>
                        <td className="px-2 text-right">{formatPrice(o.price, o.digits ?? 5)}</td>
                        <td className="px-2 text-right text-[var(--text-tertiary)]">-</td>
                        <td className="px-2 uppercase text-[var(--text-secondary)]">{o.state}</td>
                      </tr>
                    );
                  }
                  const d = item.deal;
                  return (
                    <tr
                      key={item.key}
                      data-testid={`replay-history-combined-deal-${d.ticket}`}
                      onClick={() => handleRowSelect(d.ticket)}
                      style={{ height: `${REPLAY_ROW_HEIGHT}px` }}
                      className="rtx-trade-row h-[30px] border-b border-[var(--border-tertiary)] cursor-pointer font-[var(--font-mono)] tabular-nums"
                    >
                      <td className="px-2 text-[var(--color-primary)] uppercase">DEAL</td>
                      <td className="px-2 text-[var(--text-secondary)]">
                        {formatReplayCellTime(item.sortTime)}
                      </td>
                      <td className="px-2">{d.ticket}</td>
                      <td className="px-2 font-semibold">{d.symbol}</td>
                      <td className="px-2 uppercase">{d.type}</td>
                      <td className="px-2 text-right">{formatVolume(d.volume)}</td>
                      <td className="px-2 text-right">{formatPrice(d.price, d.digits ?? 5)}</td>
                      <td className={`px-2 text-right font-semibold ${pnlClassName(d.profit)}`}>
                        {formatMoney(d.profit, currencyDigits)}
                      </td>
                      <td className="px-2 uppercase text-[var(--text-secondary)]">{d.direction}</td>
                    </tr>
                  );
                })
              )}

              {virtualWindow.bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.bottomSpacerHeight}px` }}>
                  <td colSpan={9} />
                </tr>
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'operations' && (
          <table className="rtx-trade-table w-full border-collapse text-xs">
            <thead className="rtx-trade-table__head sticky top-0 z-10 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)] text-[var(--text-secondary)]">
              <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                <th className="px-2 text-left font-medium">{t('Time')}</th>
                <th className="px-2 text-left font-medium">{t('Ticket')}</th>
                <th className="px-2 text-left font-medium">{t('Action')}</th>
                <th className="px-2 text-left font-medium">{t('Symbol')}</th>
                <th className="px-2 text-right font-medium">{t('Volume')}</th>
                <th className="px-2 text-right font-medium">{t('Price')}</th>
                <th className="px-2 text-left font-medium">{t('Status')}</th>
                <th className="px-2 text-left font-medium">{t('Details')}</th>
              </tr>
            </thead>
            <tbody>
              {virtualWindow.topSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.topSpacerHeight}px` }}>
                  <td colSpan={8} />
                </tr>
              )}

              {visibleOperations.length === 0 ? (
                <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                  <td colSpan={8} className="px-3 text-center text-[var(--text-tertiary)]">
                    {t('No replay trade operations yet')}
                  </td>
                </tr>
              ) : (
                visibleOperations.map((op) => (
                  <tr
                    key={op.id}
                    data-testid={`replay-op-row-${op.id}`}
                    style={{ height: `${REPLAY_ROW_HEIGHT}px` }}
                    className="rtx-trade-row h-[30px] border-b border-[var(--border-tertiary)] font-[var(--font-mono)] tabular-nums"
                  >
                    <td className="px-2 text-[var(--text-secondary)]">
                      {formatReplayCellTime(op.time)}
                    </td>
                    <td className="px-2">{op.ticket ?? '-'}</td>
                    <td className="px-2 font-medium">{op.action}</td>
                    <td className="px-2 font-semibold">{op.symbol}</td>
                    <td className="px-2 text-right">
                      {op.volume !== undefined ? formatVolume(op.volume) : '-'}
                    </td>
                    <td className="px-2 text-right">
                      {op.price !== undefined ? formatPrice(op.price, 5) : '-'}
                    </td>
                    <td
                      className="px-2 uppercase font-semibold"
                      style={{ color: operationStatusColorVar(op.status) }}
                    >
                      {op.status}
                    </td>
                    <td className="px-2 text-[var(--text-secondary)] truncate max-w-[260px]">
                      {op.details}
                    </td>
                  </tr>
                ))
              )}

              {virtualWindow.bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.bottomSpacerHeight}px` }}>
                  <td colSpan={8} />
                </tr>
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'journal' && (
          <table
            data-testid="replay-journal-table"
            className="rtx-journal-table rtx-trade-table w-full border-collapse text-xs"
          >
            <thead className="rtx-journal-table__head rtx-trade-table__head sticky top-0 z-10 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)] text-[var(--text-secondary)]">
              <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                <th className="px-2 text-left font-medium w-[155px]">{t('Time')}</th>
                <th className="px-2 text-left font-medium w-[75px]">{t('Level')}</th>
                <th className="px-2 text-left font-medium w-[130px]">{t('Source')}</th>
                <th className="px-2 text-left font-medium">{t('Message')}</th>
              </tr>
            </thead>
            <tbody>
              {virtualWindow.topSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.topSpacerHeight}px` }}>
                  <td colSpan={4} />
                </tr>
              )}

              {visibleJournalRows.length === 0 ? (
                <tr style={{ height: `${REPLAY_ROW_HEIGHT}px` }}>
                  <td colSpan={4} className="px-3 text-center text-[var(--text-tertiary)]">
                    {t('No replay journal entries')}
                  </td>
                </tr>
              ) : (
                visibleJournalRows.map((entry) => (
                  <tr
                    key={`j-${entry.seq}`}
                    data-testid={`replay-journal-row-${entry.seq}`}
                    style={{ height: `${REPLAY_ROW_HEIGHT}px` }}
                    className="rtx-journal-row rtx-trade-row h-[30px] border-b border-[var(--border-tertiary)] font-[var(--font-mono)] tabular-nums"
                  >
                    <td className="px-2 text-[var(--text-secondary)] whitespace-nowrap">
                      {formatReplayCellTime(entry.time)}
                    </td>
                    <td
                      className="px-2 uppercase font-semibold whitespace-nowrap"
                      style={{ color: levelBadgeColorVar(entry.level) }}
                    >
                      {entry.level}
                    </td>
                    <td className="px-2 text-[var(--text-primary)] whitespace-nowrap truncate max-w-[140px]">
                      {entry.source}
                    </td>
                    <td className="px-2 text-[var(--text-primary)] truncate max-w-[420px]">
                      {entry.message}
                    </td>
                  </tr>
                ))
              )}

              {virtualWindow.bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualWindow.bottomSpacerHeight}px` }}>
                  <td colSpan={4} />
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
};

export default VisualReplayBottomTabs;
