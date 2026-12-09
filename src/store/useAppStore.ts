import { WEB_TERMINAL_SSO_SESSION_KEY } from '../app/session/sessionIdentity';
/**
 * Global Application State Management using Zustand
 * Centralized state for trading application
 */

import { create, type Mutate, type StoreApi, type UseBoundStore } from 'zustand';
import { clearLiveQuotes, invalidateLiveQuote, pruneLiveQuotes } from '../services/liveQuotes';
import { pickAccountDisplayName } from '../utils/accountDisplayName';
import type { TradingAccountType } from '../services/tradingAccountType';
import { createJSONStorage, devtools, persist, type StateStorage } from 'zustand/middleware';
import { storeDevtoolsOptions } from './storeDevtools';
import { formatJournalLoginMessage, useSystemJournalStore } from './useSystemJournalStore';
import { hasTradeHistoryPositionLevelChanges, rememberTradeHistoryPositionLevels } from '../utils/tradeHistoryLevelCache';
import { applyPartialCloseToPosition, isOlderPositionVersion, mergePositionRecord } from '../services/positionStream';
import { readPositionStateVersion } from '../services/positionStateVersion';
import { answerOrder } from '../services/accountMetrics';
import {
  abortActiveSessionRequests,
  commitBrokerAccountSessionScope,
  createCommittedBrokerAccountSessionScope,
  emitSessionChange,
  getCommittedBrokerAccountSessionGeneration,
  getCommittedBrokerAccountSessionScope,
  onCommittedBrokerAccountSessionScopeChange,
} from '../services/brokerSession';
import {
  clearCachedAccountSessions,
  forgetAccountSession,
  rememberAccountSession,
} from '../services/accountSessionCache';
import { forgetSavedLoginsForBroker } from '../services/savedLogins';
import { SAVED_ACCOUNTS_STORAGE_KEY } from '../services/savedAccountBookmarks';
import {
  areCanonicalUpstreamTicksEqual,
  coalesceFreshestTickEntries,
  compareCanonicalTickFreshness,
} from '../utils/liveTickSemantics';
import { resolveTickStoreKey } from './tickStoreKey';
import { QUOTE_SESSION_RANGE_FIELDS, type QuoteSessionRange } from '../utils/quoteSessionRange';
import type { QuoteTradingStatusFields } from '../utils/quoteTradingStatus';
import type { SpreadMarkupQuoteTag } from '../utils/spreadMarkup';
import {
  getDailyChangeAuthorityTimestamp,
  getLastAuthorityTimestamp,
  retainSameQuoteDayDailyChange,
  retainSameQuoteDayDisplayFields,
  retainSameQuoteDayLast,
  retainSameQuoteDaySessionRangeAndAnchors,
  retainSameQuoteDayTradingStatus,
} from './appTickSessionFields';

export {
  rememberAccountSession,
  retainSameQuoteDayDailyChange,
  retainSameQuoteDayDisplayFields,
  retainSameQuoteDayLast,
};
export interface Tick extends QuoteSessionRange, QuoteTradingStatusFields, SpreadMarkupQuoteTag {
  dailyChangeInput?: import('../utils/dailyChange').DailyChangeInput;
  symbol: string;
  bid: number;
  ask: number;
  spread: number;
  timestamp: number;
  sourceTimestamp?: number;
  lp?: string;
  prevBid?: number;
  prevAsk?: number;
  dailyChange?: number;
  /** Broker event time that supplied dailyChange, independent of the latest price event. */
  dailyChangeSourceTimestamp?: number;
  high?: number;
  low?: number;
  high24h?: number;
  low24h?: number;
  volume?: number;
  bidVolume?: number;
  askVolume?: number;
  last?: number;
  /** Broker event time that supplied Last, independent of the latest price event. */
  lastSourceTimestamp?: number;
  open?: number;
  close?: number;
  tickHistory?: number[]; // For tick chart
  digits?: number; // Decimal places for price formatting
  bidDirection?: 'up' | 'down' | 'none';
  askDirection?: 'up' | 'down' | 'none';
}

export type AppTickEntry = readonly [symbol: string, tick: Tick];

export interface Position {
  protection_version?: string | number;
  id: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  openPrice: number;
  currentPrice: number;
  openTime: string;
  sl: number;
  tp: number;
  swap: number;
  commission: number;
  unrealizedPnL: number;
  margin?: number;
  used_margin?: number;
  margin_available?: boolean;
  hasBackendMargin?: boolean;
  contractSize?: number;
  contract_size?: number;
  hasBackendProfit?: boolean;
  hasBackendCurrentPrice?: boolean;
  state_version?: string | number;
  state_version_text?: string;
  price_time_msc?: string | number;
  pnl_available?: boolean;
  comment?: string;
  digits?: number;
  // Backend wire-format aliases (snake_case). Optional — preserves existing defensive fallback logic.
  open_price?: number;
  price_open?: number;
  current_price?: number;
  price_current?: number;
  price_sl?: number;
  price_tp?: number;
  unrealized_pl?: number;
  profit?: number;
  volume_lots?: number;
  lots?: number;
  quantity?: number;
  time_create?: string;
  open_time?: string;
  time?: string | number;
  time_update?: string;
  chartEntryPrice?: number;
  chartEntryTime?: string;
}

export const RECENT_OPEN_POSITION_RETENTION_MS = 30_000;

// Closed tickets must survive duplicate sockets and lagged REST snapshots.
// Scope includes credentials so a new login session never inherits tombstones.
let closedPositionScope = '';
const closedPositionTickets = new Set<number>();

// Bumped by every write that carries a broker snapshot (REST open-positions load,
// full stream snapshot). Overlay code compares it between passes to tell an
// authoritative absence apart from a transient gap in the store.
let positionsAuthoritativeSeq = 0;
export const getPositionsAuthoritativeSeq = (): number => positionsAuthoritativeSeq;

export const isConfirmedClosedPosition = (ticket: number): boolean => {
  const state = useAppStore.getState();
  return closedPositionScope === `${state.accountId ?? ''}:${state.authToken ?? ''}`
    && closedPositionTickets.has(Number(ticket));
};

export const isRecentlyAdmittedOpenPosition = (position: Position, now = Date.now()): boolean => {
  const admittedAt = Date.parse(String(position.chartEntryTime ?? ''));
  if (!Number.isFinite(admittedAt)) return false;
  const ageMs = now - admittedAt;
  return ageMs >= 0 && ageMs <= RECENT_OPEN_POSITION_RETENTION_MS;
};

// Tickets the terminal is closing or has seen closed. Recent-open retention must
// never bring one of these back onto the chart or into Trade.
const CLOSED_POSITION_TICKET_TTL_MS = 5 * 60_000;
const markedClosedPositionTickets = new Map<number, number>();
let positionCloseScope = 0;

/** Capture before an asynchronous close so its cleanup cannot affect a newer session. */
export const getPositionCloseScope = (): number => positionCloseScope;

const resetMarkedClosedPositions = (): void => {
  positionCloseScope += 1;
  markedClosedPositionTickets.clear();
};

const toPositionTicket = (value: unknown): number | null => {
  const ticket = Number(value);
  return Number.isSafeInteger(ticket) && ticket > 0 ? ticket : null;
};

export const markPositionsClosed = (ticketIds: readonly unknown[], now = Date.now()): void => {
  for (const value of ticketIds) {
    const ticket = toPositionTicket(value);
    if (ticket !== null) markedClosedPositionTickets.set(ticket, now + CLOSED_POSITION_TICKET_TTL_MS);
  }
};

/** A close that failed leaves the position open, so it may be retained again. */
export const unmarkPositionsClosed = (
  ticketIds: readonly unknown[],
  expectedScope = getPositionCloseScope(),
): void => {
  if (expectedScope !== getPositionCloseScope()) return;
  for (const value of ticketIds) {
    const ticket = toPositionTicket(value);
    if (ticket !== null) markedClosedPositionTickets.delete(ticket);
  }
};

export const isPositionMarkedClosed = (ticketId: unknown, now = Date.now()): boolean => {
  const ticket = toPositionTicket(ticketId);
  if (ticket === null) return false;
  const expiresAt = markedClosedPositionTickets.get(ticket);
  if (expiresAt === undefined) return false;
  if (expiresAt > now) return true;
  markedClosedPositionTickets.delete(ticket);
  return false;
};

const isRetainableOpenPosition = (position: Position, now: number): boolean => (
  isRecentlyAdmittedOpenPosition(position, now) && !isPositionMarkedClosed(position.id, now)
);

// Tickets kept only by recent-open retention, and the timer that drops them once
// retention ends even if no further position update arrives.
let retainedOnlyTickets = new Set<number>();

// Positions read clock. Every broker read takes a start stamp (beginPositionsRead) and
// every stream or local write stamps the tickets it touches. Stamps only compare.
let positionsReadClock = 0;
const nextPositionsClock = (): number => {
  positionsReadClock += 1;
  return positionsReadClock;
};
/** Call before issuing a complete positions read; pass the result as readStartedAt. */
export const beginPositionsRead = (): number => nextPositionsClock();

// Tickets a complete broker read has listed, with the start stamp of the read that
// confirmed them. A later complete read that omits a confirmed ticket closes it, unless
// a stream or local write touched the ticket after that read started. Recent-open
// retention protects only fills that no read has confirmed yet (the fast-fill gap).
const confirmedAt = new Map<number, number>();
export const isConfirmedOpenPosition = (ticket: unknown): boolean => (
  confirmedAt.has(Number(ticket))
);
// Ticket -> stamp of the last stream or local write that touched it.
const touchedAt = new Map<number, number>();
// Short-lived guard preventing same-version/unversioned lagging WS frames from
// reverting a confirmed local partial-close volume back to its pre-close lot size.
const PARTIAL_CLOSE_GUARD_TTL_MS = 15_000;
const partialCloseGuard = new Map<number, {
  baseVersion: string | null;
  targetVolume: number;
  stamp: number;
  expiresAt: number;
}>();
// Start stamp of the newest committed complete read. Older complete reads are discarded.
let lastCommittedReadStartedAt = 0;
// Confirmed tickets that a later read omitted, with their expiry. Chart and Trade
// read this decision through isConfirmedClosedBySnapshot instead of keeping them.
const closedBySnapshotTickets = new Map<number, number>();

export const isConfirmedClosedBySnapshot = (ticket: unknown, now = Date.now()): boolean => {
  const id = Number(ticket);
  const expiresAt = closedBySnapshotTickets.get(id);
  if (expiresAt === undefined) return false;
  if (expiresAt > now) return true;
  closedBySnapshotTickets.delete(id);
  return false;
};
let retentionPruneTimer: ReturnType<typeof setTimeout> | null = null;

const clearRetentionPruneTimer = (): void => {
  if (retentionPruneTimer !== null) {
    clearTimeout(retentionPruneTimer);
    retentionPruneTimer = null;
  }
};

export const shouldReplaceOpenPositionSnapshot = (
  incoming: readonly Position[],
  current: readonly Position[],
  now = Date.now(),
): boolean => (
  incoming.length > 0
  || !current.some((position) => isRetainableOpenPosition(position, now) && !confirmedAt.has(Number(position.id)))
);

const isRenderableOpenPosition = (position: Pick<Position, 'symbol' | 'volume' | 'quantity'>): boolean => (
  Boolean(String(position.symbol ?? '').trim())
  && Number(position.volume ?? position.quantity ?? 0) > 0
);

export interface Order {
  id: string;
  symbol: string;
  type: 'LIMIT' | 'STOP' | 'STOP_LIMIT';
  side: 'BUY' | 'SELL';
  volume: number;
  price: number;
  triggerPrice?: number;
  sl?: number;
  tp?: number;
  status: 'PENDING' | 'TRIGGERED' | 'FILLED' | 'CANCELLED';
  createdAt: string;
}

export interface Account {
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  unrealizedPL: number;
  marginLevel: number;
  credit?: number;
  hasBackendBalance?: boolean;
  hasBackendMargin?: boolean;
  hasBackendUnrealizedPL?: boolean;
  hasBackendCredit?: boolean;
  hasBackendFloatingPnL?: boolean;
  hasBackendEquity?: boolean;
  hasBackendFreeMargin?: boolean;
  hasBackendMarginLevel?: boolean;
  publicationToken?: string;
  metricsScope?: string;
  calculationVersion?: string;
  marginCalculationVersion?: string;
  configurationVersion?: string;
  metricsStatus?: string;
  /** Set when the backend said margin cannot be valued (available:false); margin fields are then unavailable, not 0. */
  metricsMarginUnavailable?: boolean;
  marketClosed?: boolean;
  metricUpdatedAt?: Partial<Record<'balance' | 'equity' | 'margin' | 'freeMargin' | 'unrealizedPL' | 'marginLevel' | 'credit', number>>;
  // Server times (ms) of the values held, present only when the server supplied them.
  // Client clock values are never stored here.
  metricsAsOf?: number;
  metricsCalculatedAt?: number;
  // Client clock only: REST request start of the answer that produced the values held.
  metricsSentAt?: number;
  // Client clock only: the held value's own client time (request start, or receipt for a frame).
  metricsClientAt?: number;
  currency: string;
  currencyDigits?: number;
  leverage: number;
  status?: string;
}

export interface Trade {
  id: number;
  symbol: string;
  type: string;
  side: string;
  volume: number;
  openPrice: number;
  closePrice?: number;
  openTime: string;
  closeTime?: string;
  profit: number;
  commission: number;
  swap: number;
  sl?: number;
  tp?: number;
  status?: string;
  positionId?: number;
  orderTicket?: number;
  dealTicket?: number;
  dealType?: string;
  entry?: string;
  orderType?: string;
  fee?: number;
  magicNumber?: number;
  comment?: string;
  contractSize?: number;
  digits?: number;
  historySource?: 'closed-position' | 'deal' | 'order';
  canceled?: boolean;
  canceledAt?: number;
  clientOrderId?: string;
  placementErrorCode?: string;
  placementErrorMessage?: string;
}

export interface SavedAccount {
  login: number;
  name: string;
  server: string;
  brokerId?: string;
  serverUrl?: string;
  accountType?: TradingAccountType;
  /** Legacy compatibility only; old logins defaulted this to true. */
  isLive?: boolean;
  lastUsed?: number;
  isFavorite?: boolean;
}

export interface TradeApiStatus {
  loading: boolean;
  error: string | null;
  lastUpdated: number | null;
  lastStartedAt: number | null;
}

interface AppState {
  // Authentication
  isAuthenticated: boolean;
  isInvestorSession: boolean;
  accountId: string | null;
  authToken: string | null;
  refreshToken: string | null;
  tokenExpiresAt: number | null;
  isRefreshing: boolean;

  // Market Data
  ticks: Record<string, Tick>;
  tickLookup: Record<string, string>;
  /** Number of keys in `ticks`; maintained O(1) on writes. Read through selectTickCount. */
  tickCount: number;
  /** The `ticks` object `tickCount` was computed for (detects direct setState({ ticks })). */
  tickCountSource: Record<string, Tick>;
  selectedSymbol: string;

  // Trading
  positions: Position[];
  orders: Order[];
  trades: Trade[];

  // Account
  account: Account | null;
  savedAccounts: SavedAccount[];

  // UI State
  isChartMaximized: boolean;
  chartType: 'candlestick' | 'line' | 'area';
  timeframe: '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
  orderVolume: number;

  // WebSocket
  wsConnected: boolean;

  // Trade API REST lifecycle
  tradeApiStatus: TradeApiStatus;

  // Loading States
  isLoadingAccount: boolean;
  isLoadingPositions: boolean;
  isPlacingOrder: boolean;

  // Bootstrap (MT5-style post-login data loading)
  isBootstrapping: boolean;
  bootstrapStep: string;

  // Actions
  setAuthenticated: (
    isAuth: boolean,
    accountId?: string,
    authToken?: string,
    refreshToken?: string,
    expiresAt?: number,
    savedAccount?: SavedAccount,
    source?: 'web-terminal-sso',
  ) => void;
  setAuthTokens: (authToken: string, refreshToken?: string, expiresAt?: number) => void;
  setIsRefreshing: (isRefreshing: boolean) => void;
  setInvestorSession: (isInvestor: boolean) => void;
  setAuthToken: (token: string | null) => void;
  clearAuth: () => void;
  logout: () => void;
  setTick: (symbol: string, tick: Tick) => void;
  setTicksBatch: (ticks: readonly AppTickEntry[]) => void;
  setTicks: (ticks: Record<string, Tick>) => void;
  setSelectedSymbol: (symbol: string) => void;
  setPositions: (positions: Position[], options?: { closedTickets?: number[]; removedTickets?: number[]; touchedTickets?: readonly number[]; partialReducedTickets?: readonly number[]; readStartedAt?: number; unlistedTickets?: readonly number[] }) => void;
  setOrders: (orders: Order[]) => void;
  setTrades: (trades: Trade[]) => void;
  /** Merges a limited (newest-rows) history refresh into the loaded list; see mergeTradeHistory. */
  mergeTrades: (trades: Trade[], options?: MergeTradeHistoryOptions) => boolean;
  setAccount: (account: Account | null) => void;
  addSavedAccount: (account: SavedAccount) => void;
  removeSavedAccount: (login: number, server?: string, identity?: Pick<SavedAccount, 'brokerId' | 'serverUrl'>) => Promise<'removed' | 'bookmark-only' | undefined>;
  setActiveAccount: (login: number) => void;
  setChartMaximized: (isMaximized: boolean) => void;
  setChartType: (type: 'candlestick' | 'line' | 'area') => void;
  setTimeframe: (tf: '1m' | '5m' | '15m' | '1h' | '4h' | '1d') => void;
  setOrderVolume: (volume: number) => void;
  setWsConnected: (connected: boolean) => void;
  setTradeApiStatus: (status: Partial<TradeApiStatus>) => void;
  setLoadingStates: (states: Partial<{
    isLoadingAccount: boolean;
    isLoadingPositions: boolean;
    isPlacingOrder: boolean;
  }>) => void;
  setBootstrapping: (isBootstrapping: boolean, step?: string) => void;
  reset: () => void;
}

export const isInvestorJwtToken = (token?: string | null): boolean => {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded = typeof atob === 'function' ? atob(padded) : '';
    if (!decoded) return false;
    const payload = JSON.parse(decoded) as { investor?: unknown; login_type?: unknown };
    return payload.investor === true || payload.login_type === 'investor';
  } catch {
    return false;
  }
};

const INITIAL_TICKS: Record<string, Tick> = {};

const initialState = {
  isAuthenticated: false,
  isInvestorSession: false,
  accountId: null,
  authToken: null,
  refreshToken: null,
  tokenExpiresAt: null,
  isRefreshing: false,
  ticks: INITIAL_TICKS,
  tickLookup: {},
  tickCount: 0,
  tickCountSource: INITIAL_TICKS,
  selectedSymbol: '',
  positions: [],
  orders: [],
  trades: [],
  account: null,
  savedAccounts: [],
  isChartMaximized: false,
  chartType: 'candlestick' as const,
  timeframe: '1m' as const,
  orderVolume: 0.01,
  wsConnected: false,
  tradeApiStatus: {
    loading: false,
    error: null,
    lastUpdated: null,
    lastStartedAt: null,
  },
  isLoadingAccount: false,
  isLoadingPositions: false,
  isPlacingOrder: false,
  isBootstrapping: false,
  bootstrapStep: '',
};

const CREDENTIAL_STORAGE_KEYS = [
  'mt5_credentials',
  'mt5_auto_login',
  'rtx_saved_password',
];

const clearLegacyCredentialStorage = () => {
  if (typeof window === 'undefined') return;
  CREDENTIAL_STORAGE_KEYS.forEach((key) => localStorage.removeItem(key));
};

const dispatchAuthTokenUpdated = () => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event('auth:token-updated'));
};

const sanitizeSavedAccount = (account: SavedAccount | (SavedAccount & { password?: unknown })): SavedAccount | null => {
  if (!account || typeof account !== 'object') return null;
  const login = Number(account.login);
  const server = typeof account.server === 'string' ? account.server.trim() : '';
  if (!Number.isSafeInteger(login) || login <= 0 || !server) return null;
  const brokerId = typeof account.brokerId === 'string' ? account.brokerId.trim() : '';
  const accountType = account.accountType === 'demo' || account.accountType === 'real' || account.accountType === 'contest'
    ? account.accountType : undefined;
  const serverUrl = typeof account.serverUrl === 'string' && account.serverUrl.trim()
    ? createCommittedBrokerAccountSessionScope({
      authenticated: false, brokerId: '', serverUrl: account.serverUrl,
    }).serverUrl
    : '';
  // Only account labels and preferences belong in persistent storage.
  // Never copy credentials or arbitrary fields from a legacy saved account.
  return {
    login,
    name: pickAccountDisplayName(account.name),
    server,
    ...(brokerId ? { brokerId } : {}),
    ...(serverUrl ? { serverUrl } : {}),
    ...(accountType ? { accountType, isLive: accountType === 'real' }
      : typeof account.isLive === 'boolean' ? { isLive: account.isLive } : {}),
    ...(typeof account.isFavorite === 'boolean' ? { isFavorite: account.isFavorite } : {}),
    ...(Number.isFinite(account.lastUsed) ? { lastUsed: account.lastUsed } : {}),
  };
};

const sanitizeSavedAccounts = (accounts: unknown): SavedAccount[] => {
  if (!Array.isArray(accounts)) return [];
  return accounts
    .map((account) => sanitizeSavedAccount(account as SavedAccount & { password?: unknown }))
    .filter((account): account is SavedAccount => account !== null);
};

export { SAVED_ACCOUNTS_STORAGE_KEY } from '../services/savedAccountBookmarks';

const readSavedAccounts = (): SavedAccount[] | null => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);
    return raw === null ? null : sanitizeSavedAccounts(JSON.parse(raw));
  } catch {
    return null;
  }
};

const persistSavedAccounts = (accounts: SavedAccount[]): void => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, JSON.stringify(sanitizeSavedAccounts(accounts)));
  } catch {
    // A storage failure must not interrupt account login or live trading.
  }
};

clearLegacyCredentialStorage();

export const normalizeTickLookupKey = (symbol: string | undefined | null): string => (
  String(symbol || '').trim().toUpperCase()
);

export const getTickBaseLookupKey = (symbol: string | undefined | null): string => (
  normalizeTickLookupKey(symbol).split('.')[0]
);

const buildTickLookup = (ticks: Record<string, Tick>): Record<string, string> => {
  const lookup: Record<string, string> = {};

  Object.entries(ticks).forEach(([storeSymbol, tick]) => {
    const normalizedStoreSymbol = normalizeTickLookupKey(storeSymbol);
    const normalizedTickSymbol = normalizeTickLookupKey(tick?.symbol);
    const baseSymbol = getTickBaseLookupKey(normalizedStoreSymbol || normalizedTickSymbol);
    if (!normalizedStoreSymbol && !normalizedTickSymbol) return;

    if (normalizedStoreSymbol) lookup[normalizedStoreSymbol] = storeSymbol;
    if (normalizedTickSymbol) lookup[normalizedTickSymbol] = storeSymbol;

    const currentBaseKey = lookup[baseSymbol];
    const currentBaseTick = currentBaseKey ? ticks[currentBaseKey] : undefined;
    if (baseSymbol && (!currentBaseTick || compareCanonicalTickFreshness(currentBaseTick, tick) > 0)) {
      lookup[baseSymbol] = storeSymbol;
    }
  });

  return lookup;
};

const updateTickLookup = (
  currentLookup: Record<string, string>,
  currentTicks: Record<string, Tick>,
  storeSymbol: string,
  tick: Tick,
  previousLookup: Record<string, string>,
): Record<string, string> => {
  const normalizedStoreSymbol = normalizeTickLookupKey(storeSymbol);
  const normalizedTickSymbol = normalizeTickLookupKey(tick?.symbol);
  const baseSymbol = getTickBaseLookupKey(normalizedStoreSymbol || normalizedTickSymbol);
  if (!normalizedStoreSymbol && !normalizedTickSymbol) return currentLookup;

  let nextLookup = currentLookup;
  const setLookup = (key: string, value: string) => {
    if (nextLookup[key] === value) return;
    // One batch owns one copy. Cloning the growing dictionary for every new
    // symbol makes the initial catalog quote batch quadratic.
    if (nextLookup === previousLookup) nextLookup = { ...previousLookup };
    nextLookup[key] = value;
  };

  if (normalizedStoreSymbol) setLookup(normalizedStoreSymbol, storeSymbol);
  if (normalizedTickSymbol) setLookup(normalizedTickSymbol, storeSymbol);

  const currentBaseKey = baseSymbol ? nextLookup[baseSymbol] : undefined;
  const currentBaseTick = currentBaseKey ? currentTicks[currentBaseKey] : undefined;
  // Equal-time aliases retain the existing base owner so iteration order does
  // not make an unsuffixed lookup flap between broker suffixes.
  if (baseSymbol && (!currentBaseTick || compareCanonicalTickFreshness(currentBaseTick, tick) > 0)) {
    setLookup(baseSymbol, storeSymbol);
  }

  return nextLookup;
};

const upsertSavedAccount = (accounts: unknown, account: SavedAccount): SavedAccount[] => {
  const retained = sanitizeSavedAccounts(accounts);
  const safeAccount = sanitizeSavedAccount(account);
  if (!safeAccount) return retained;

  const nextAccount = { ...safeAccount, lastUsed: Date.now() };
  const hasCanonicalOwner = Boolean(safeAccount.brokerId && safeAccount.serverUrl);
  const matchingIndices = retained.flatMap((candidate, index) => {
    if (candidate.login !== safeAccount.login) return [];
    const sameCanonicalOwner = Boolean(hasCanonicalOwner
      && candidate.brokerId === safeAccount.brokerId && candidate.serverUrl === safeAccount.serverUrl);
    const compatibleDisplayAlias = candidate.server === safeAccount.server
      && (hasCanonicalOwner
        ? (!candidate.brokerId || candidate.brokerId === safeAccount.brokerId)
          && (!candidate.serverUrl || candidate.serverUrl === safeAccount.serverUrl)
        : candidate.brokerId === safeAccount.brokerId && candidate.serverUrl === safeAccount.serverUrl);
    return sameCanonicalOwner || compatibleDisplayAlias ? [index] : [];
  });
  if (matchingIndices.length === 0) return [...retained, nextAccount];

  // A restored session can first bookmark its endpoint, then a later accepted
  // login supplies the display name. Merge only proven canonical aliases (or
  // the exact legacy label being upgraded) and retain the favorite preference.
  const matchingAccounts = matchingIndices.map(index => retained[index]);
  const favorite = safeAccount.isFavorite
    ?? matchingAccounts.find(account => account.isFavorite === true)?.isFavorite
    ?? matchingAccounts.find(account => typeof account.isFavorite === 'boolean')?.isFavorite;
  const accountType = safeAccount.accountType
    ?? matchingAccounts.find(account => account.accountType !== undefined)?.accountType;
  const merged = {
    ...matchingAccounts[0], ...nextAccount,
    ...(favorite !== undefined ? { isFavorite: favorite } : {}),
    ...(accountType ? { accountType, isLive: accountType === 'real' } : {}),
  };
  const matchingSet = new Set(matchingIndices);
  return retained.flatMap((candidate, index) => (
    index === matchingIndices[0] ? [merged] : matchingSet.has(index) ? [] : [candidate]
  ));
};

const coalesceAppTickEntries = (
  entries: readonly AppTickEntry[],
): AppTickEntry[] => {
  const reportInvalidTick = (symbol: string, error: unknown) => {
    console.error(`[AppStore] Ignoring invalid tick for ${symbol}:`, error);
  };
  const latestTicks = coalesceFreshestTickEntries(entries, reportInvalidTick);
  const latestDailyChangeTicks = new Map<string, Tick>();
  const latestLastTicks = new Map<string, Tick>();
  const latestTradingStatusTicks = new Map<string, Tick>();
  const latestSessionTicks = new Map<string, Tick>();

  // The generic freshness coalescer correctly chooses the newest price, but a
  // later sparse frame can otherwise erase optional metadata before merge with
  // store state. Track authoritative session fields independently.
  entries.forEach(([symbol, tick]) => {
    try {
      const normalized = retainSameQuoteDayDisplayFields(undefined, tick);
      const existingSession = latestSessionTicks.get(symbol);
      latestSessionTicks.set(
        symbol,
        existingSession ? retainSameQuoteDaySessionRangeAndAnchors(normalized, existingSession) : normalized,
      );
      const incomingAuthority = getDailyChangeAuthorityTimestamp(normalized);
      const existing = latestDailyChangeTicks.get(symbol);
      const existingAuthority = existing ? getDailyChangeAuthorityTimestamp(existing) : null;
      if (
        incomingAuthority !== null
        && (existingAuthority === null || incomingAuthority >= existingAuthority)
      ) {
        latestDailyChangeTicks.set(symbol, normalized);
      }
      const incomingLastAuthority = getLastAuthorityTimestamp(normalized);
      const existingLast = latestLastTicks.get(symbol);
      const existingLastAuthority = existingLast ? getLastAuthorityTimestamp(existingLast) : null;
      if (
        incomingLastAuthority !== null
        && (existingLastAuthority === null || incomingLastAuthority >= existingLastAuthority)
      ) {
        latestLastTicks.set(symbol, normalized);
      }
      if (normalized.tradingStatus !== undefined) {
        const existingTradingStatus = latestTradingStatusTicks.get(symbol);
        if (!existingTradingStatus || compareCanonicalTickFreshness(existingTradingStatus, normalized) >= 0) {
          latestTradingStatusTicks.set(symbol, normalized);
        }
      }
    } catch (error) {
      reportInvalidTick(symbol, error);
    }
  });

  return latestTicks.map(([symbol, tick]) => {
    const dailyChangeTick = latestDailyChangeTicks.get(symbol);
    const lastTick = latestLastTicks.get(symbol);
    const tradingStatusTick = latestTradingStatusTicks.get(symbol);
    const sessionTick = latestSessionTicks.get(symbol);
    const withDailyChange = retainSameQuoteDayDailyChange(dailyChangeTick, tick);
    const withLast = retainSameQuoteDayLast(lastTick, withDailyChange);
    const withStatus = retainSameQuoteDayTradingStatus(tradingStatusTick, withLast);
    return [symbol, retainSameQuoteDaySessionRangeAndAnchors(sessionTick, withStatus)] as const;
  });
};

const applyAppTickBatch = (
  state: AppState,
  entries: readonly AppTickEntry[],
): AppState | Pick<AppState, 'ticks' | 'tickLookup' | 'tickCount' | 'tickCountSource'> => {
  const latestTicks = coalesceAppTickEntries(entries);
  let addedKeys = 0;

  let nextTicks = state.ticks;
  let nextLookup = state.tickLookup;
  let changed = false;

  latestTicks.forEach(([symbol, tick]) => {
    const prevTick = nextTicks[symbol];
    const normalizedIncoming = retainSameQuoteDayDisplayFields(undefined, { ...tick });
    const freshness = prevTick ? compareCanonicalTickFreshness(prevTick, normalizedIncoming) : 1;

    // A delayed full quote may still contain newer session metadata than the
    // percentage currently attached to the latest price. Merge that one field
    // onto the selected quote without allowing stale price/LP/OHLC metadata to
    // regress the executable tick.
    if (prevTick && freshness < 0) {
      const metadataCorrection = retainSameQuoteDayDisplayFields(normalizedIncoming, prevTick);
      if (metadataCorrection === prevTick) return;
      if (!changed) nextTicks = { ...state.ticks };
      nextTicks[symbol] = metadataCorrection;
      changed = true;
      return;
    }

    // Price-only frames are common, so keep a valid percentage within the same
    // inferred quote day. Never carry it over a day boundary: that would show
    // yesterday's session-relative value until another full quote arrived.
    const candidate: Tick = retainSameQuoteDayDisplayFields(prevTick, normalizedIncoming);
    QUOTE_SESSION_RANGE_FIELDS.forEach((field) => {
      if (candidate[field] === undefined && prevTick?.[field] !== undefined) {
        candidate[field] = prevTick[field];
      }
    });
    if (candidate.lp === undefined && prevTick?.lp !== undefined) {
      candidate.lp = prevTick.lp;
    }
    if (candidate.volume === undefined && prevTick?.volume !== undefined) {
      candidate.volume = prevTick.volume;
    }
    if (candidate.digits === undefined && prevTick?.digits !== undefined) {
      candidate.digits = prevTick.digits;
    }
    if (candidate.tradingStatus === undefined && prevTick?.tradingStatus !== undefined) {
      candidate.tradingStatus = prevTick.tradingStatus;
    }

    if (freshness === 0 && areCanonicalUpstreamTicksEqual(prevTick, candidate)) return;

    // A same-time payload is a correction, not another chronological tick.
    // Its direction remains anchored to the last strictly older event.
    const previousBid = freshness === 0 ? prevTick?.prevBid : prevTick?.bid;
    const previousAsk = freshness === 0 ? prevTick?.prevAsk : prevTick?.ask;
    const rawBidDirection: 'up' | 'down' | 'none' = previousBid === undefined
      ? (prevTick?.bidDirection ?? 'none')
      : candidate.bid > previousBid
        ? 'up'
        : candidate.bid < previousBid
          ? 'down'
          : (prevTick?.bidDirection ?? 'none');
    const rawAskDirection: 'up' | 'down' | 'none' = previousAsk === undefined
      ? (prevTick?.askDirection ?? 'none')
      : candidate.ask > previousAsk
        ? 'up'
        : candidate.ask < previousAsk
          ? 'down'
          : (prevTick?.askDirection ?? 'none');
    const bidDirection: 'up' | 'down' | 'none' = rawBidDirection !== 'none' ? rawBidDirection : rawAskDirection;
    const askDirection: 'up' | 'down' | 'none' = rawAskDirection !== 'none' ? rawAskDirection : rawBidDirection;

    const nextTick: Tick = {
      ...candidate,
      prevBid: previousBid,
      prevAsk: previousAsk,
      bidDirection,
      askDirection,
    };

    if (!changed) nextTicks = { ...state.ticks };
    if (prevTick === undefined) addedKeys += 1;
    nextTicks[symbol] = nextTick;
    nextLookup = updateTickLookup(nextLookup, nextTicks, symbol, nextTick, state.tickLookup);
    changed = true;
  });

  return changed
    ? { ticks: nextTicks, tickLookup: nextLookup, tickCount: selectTickCount(state) + addedKeys, tickCountSource: nextTicks }
    : state;
};

// O(1) on the hot path: the store maintains the count on every ticks write. If `ticks` was
// replaced directly (setState({ ticks })) the cached source no longer matches, so fall back to an
// exact recount instead of returning a stale number.
export const selectTickCount = (
  state: { ticks: Record<string, Tick>; tickCount?: number; tickCountSource?: Record<string, Tick> },
): number => (
  state.tickCountSource === state.ticks && state.tickCount !== undefined
    ? state.tickCount
    : Object.keys(state.ticks).length
);

export const resolveTickFromLookup = (
  ticks: Record<string, Tick>,
  tickLookup: Record<string, string>,
  symbol: string,
): Tick | undefined => {
  // Same key rule as the SL/TP feed-activity stamp (store/tickStoreKey.ts). Stream and
  // execution lookup stays exact: no base-symbol fallback (XAUUSD never resolves to XAUUSD.RAW).
  const key = resolveTickStoreKey(ticks, tickLookup, symbol);
  return key === undefined ? undefined : ticks[key];
};

let lastHistoryCachePositions: Position[] | null = null;
let lastHistoryCacheAccountId: string | null | undefined;
let lastHistoryCacheScope: ReturnType<typeof getCommittedBrokerAccountSessionScope> | null = null;

const resetPositionTrackingState = (): void => {
  clearRetentionPruneTimer();
  retainedOnlyTickets = new Set<number>();
  closedPositionTickets.clear();
  closedPositionScope = '';
  confirmedAt.clear();
  touchedAt.clear();
  partialCloseGuard.clear();
  closedBySnapshotTickets.clear();
  lastCommittedReadStartedAt = 0;
  lastHistoryCachePositions = null;
  lastHistoryCacheAccountId = undefined;
  lastHistoryCacheScope = null;
  resetMarkedClosedPositions();
};

// persist() calls setItem on every store update, including each tick batch.
// The persisted slice is tiny and almost never changes, so skip the (sync)
// localStorage write when the stored value is already identical. Comparing with
// the real stored value stays correct if another writer touched the key.
const dedupedLocalStorage: StateStorage = {
  getItem: (name) => localStorage.getItem(name),
  setItem: (name, value) => {
    if (localStorage.getItem(name) === value) return;
    localStorage.setItem(name, value);
  },
  removeItem: (name) => localStorage.removeItem(name),
};

const TRADE_HISTORY_MAX_ROWS = 500;

export interface MergeTradeHistoryOptions {
  /**
   * Rows from a truncated deal page whose entry deal is not provably in the page. They are never
   * stored. A row whose position is already held with a close time at or after the row's own is
   * covered and ignored; any other (a newer exit, an unknown position) sets needsFullRead.
   */
  unverified?: readonly Trade[];
  /** Late result of an older read: add missing rows, never overwrite a row already held. */
  preferExisting?: boolean;
}

const shallowSameRow = (a: Trade, b: Trade): boolean => {
  if (a === b) return true;
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (left[key] !== right[key]) return false;
  }
  return true;
};

/**
 * Merges a limited history refresh (newest rows only) into the history already loaded.
 * Rows are keyed `${type}:${id}`, so a row is never duplicated, and a row from another source
 * (closed-position or standalone deal rows) whose id or positionId matches a held `closed:<id>`
 * row is dropped: one position is one row. Incoming rows win unless preferExisting is set; a row
 * identical to the held one keeps the held object. Order and cap match fetchOrderHistory: newest
 * close first, at most 500 rows. The returned array is the `existing` array itself when nothing
 * changed, so the store can skip the update.
 */
export const mergeTradeHistory = (
  existing: Trade[],
  incoming: Trade[],
  options: MergeTradeHistoryOptions = {},
): { trades: Trade[]; needsFullRead: boolean } => {
  const keyOf = (trade: Trade): string => `${trade?.type}:${trade?.id}`;
  const timeOf = (trade: Trade): number => Date.parse(trade?.closeTime ?? trade?.openTime) || 0;
  const positionIdOf = (trade: Trade): number => Number((trade as { positionId?: unknown }).positionId);
  const unverified = options.unverified ?? [];
  if (incoming.length === 0 && unverified.length === 0) return { trades: existing, needsFullRead: false };
  const byKey = new Map<string, Trade>();
  const heldClosedIds = new Set<string>();
  for (const trade of existing) {
    byKey.set(keyOf(trade), trade);
    if (trade?.type === 'closed') heldClosedIds.add(String(trade.id));
  }
  // A non-`closed` row belongs to a held `closed:<id>` position when its positionId matches, or — for a
  // closed-position row only, whose id IS the position ticket — when its id matches. A standalone deal row's
  // id is a deal ticket and is never compared with position ids.
  const coveredByClosedRow = (trade: Trade): boolean => {
    if (trade?.type === 'closed') return false;
    const positionId = positionIdOf(trade);
    if (positionId > 0 && heldClosedIds.has(String(positionId))) return true;
    return (trade as { historySource?: unknown }).historySource === 'closed-position'
      && heldClosedIds.has(String(trade?.id));
  };
  for (const trade of incoming) {
    const key = keyOf(trade);
    if (coveredByClosedRow(trade)) continue;
    const held = byKey.get(key);
    if (held) {
      if (options.preferExisting || shallowSameRow(held, trade)) continue;
    }
    byKey.set(key, trade);
    if (trade?.type === 'closed') heldClosedIds.add(String(trade.id));
  }
  let needsFullRead = false;
  for (const trade of unverified) {
    // An exit deal keeps its own deal id; the full read stores the position as closed:<positionId>.
    const positionId = positionIdOf(trade);
    const heldByPosition = positionId > 0 ? byKey.get(`closed:${positionId}`) : undefined;
    const held = heldByPosition ?? byKey.get(keyOf(trade));
    const sameSymbol = held && String(held.symbol).toUpperCase() === String(trade.symbol).toUpperCase();
    if (!(held && sameSymbol && timeOf(held) >= timeOf(trade))) needsFullRead = true;
  }
  // The other direction: a row held from another source before its `closed:<id>` row arrived is dropped
  // now, so one position never stays as two rows.
  const merged = Array.from(byKey.values())
    .filter((trade) => !coveredByClosedRow(trade))
    .sort((a, b) => timeOf(b) - timeOf(a))
    .slice(0, TRADE_HISTORY_MAX_ROWS);
  const unchanged = merged.length === existing.length && merged.every((row, index) => row === existing[index]);
  return { trades: unchanged ? existing : merged, needsFullRead };
};

type AppStore = UseBoundStore<Mutate<StoreApi<AppState>, [
  ['zustand/devtools', never],
  ['zustand/persist', Partial<AppState>],
]>>;

export const useAppStore: AppStore = create<AppState>()(
  devtools(
    persist<AppState, [['zustand/devtools', never]], [], Partial<AppState>>(
      (set) => ({
        ...initialState,
        savedAccounts: readSavedAccounts() ?? [],

        setAuthenticated: (isAuth, accountId, authToken, refreshToken, expiresAt, savedAccount, source) => {
          // Bind the bookmark and the published session to the same accepted
          // broker identity. Display names may differ from opaque broker IDs.
          const nextSessionScope = createCommittedBrokerAccountSessionScope({
            authenticated: isAuth,
            accountId: accountId || null,
          });
          const authenticatedSavedAccount = savedAccount && isAuth
            && String(savedAccount.login) === String(accountId)
            ? {
              ...savedAccount,
              brokerId: nextSessionScope.brokerId || undefined,
              serverUrl: nextSessionScope.serverUrl || undefined,
            }
            : savedAccount;
          const previousAuthState = useAppStore.getState();
          const nextAccountIdForJournal = accountId || null;
          const isSwitchingAccount = isAuth
            && previousAuthState.isAuthenticated
            && previousAuthState.accountId !== nextAccountIdForJournal;
          const isEndingSessionViaSetAuth = !isAuth
            && (previousAuthState.isAuthenticated || previousAuthState.accountId !== null);
          if (isSwitchingAccount || isEndingSessionViaSetAuth) {
            useSystemJournalStore.getState().resetForSessionChange();
          }
          if (isAuth && accountId) {
            // Log successful login to system journal
            useSystemJournalStore.getState().addLog('System', formatJournalLoginMessage(accountId));
          }

          if (isAuth && accountId && authToken && typeof window !== 'undefined') {
            if (source === 'web-terminal-sso' && nextSessionScope.brokerId) {
              localStorage.setItem(WEB_TERMINAL_SSO_SESSION_KEY, JSON.stringify([nextSessionScope.brokerId, accountId]));
            } else {
              localStorage.removeItem(WEB_TERMINAL_SSO_SESSION_KEY);
            }
          }

          let sessionChangeReason: 'login' | 'account_change' | 'token_rotation' | null = null;
          let shouldResetPositionTracking = false;
          set((state) => {
            const nextAccountId = accountId || null;
            const authenticatedSessionChanged = isAuth && (
              !state.isAuthenticated
              || state.accountId !== nextAccountId
            );
            shouldResetPositionTracking = !isAuth || authenticatedSessionChanged;
            // FIX: Account identity is part of market-data ownership even when
            // broker URL and authentication boolean do not change.
            if (authenticatedSessionChanged) {
              sessionChangeReason = state.isAuthenticated ? 'account_change' : 'login';
            } else if (isAuth && state.authToken !== (authToken || null)) {
              sessionChangeReason = 'token_rotation';
            }

            return {
              isAuthenticated: isAuth,
              isInvestorSession: isAuth ? isInvestorJwtToken(authToken) : false,
              accountId: nextAccountId,
              authToken: authToken || null,
              refreshToken: refreshToken || null,
              tokenExpiresAt: expiresAt || null,
              ...(authenticatedSessionChanged ? {
                account: null,
                positions: [],
                orders: [],
                trades: [],
              } : {}),
              ...(authenticatedSavedAccount ? {
                savedAccounts: upsertSavedAccount(state.savedAccounts, authenticatedSavedAccount),
              } : {}),
            };
          });
          if (shouldResetPositionTracking) resetPositionTrackingState();
          if (isAuth && accountId && authToken && typeof window !== 'undefined') {
            sessionStorage.removeItem('account_login');
            localStorage.setItem('account_login', accountId);
          }
          commitBrokerAccountSessionScope(nextSessionScope);
          if (isAuth && accountId && authToken) {
            rememberAccountSession({
              brokerId: nextSessionScope.brokerId,
              serverUrl: nextSessionScope.serverUrl,
              login: accountId,
              expiresAt,
            });
          }
          if (sessionChangeReason && sessionChangeReason !== 'token_rotation') clearLiveQuotes();
          if (sessionChangeReason) emitSessionChange(sessionChangeReason);
        },

        setAuthTokens: (authToken, refreshToken, expiresAt) => {
          let tokenRotated = false;
          // Write to localStorage so the API client (which reads from localStorage) picks up the new token
          if (typeof window !== 'undefined') {
            if (authToken) localStorage.setItem('auth_token', authToken);
            if (refreshToken) localStorage.setItem('refresh_token', refreshToken);
            if (expiresAt) localStorage.setItem('token_expires_at', new Date(expiresAt).toISOString());
          }
          set((state) => {
            tokenRotated = state.authToken !== authToken;
            return {
              authToken,
              refreshToken: refreshToken !== undefined ? refreshToken : state.refreshToken,
              tokenExpiresAt: expiresAt !== undefined ? expiresAt : state.tokenExpiresAt
            };
          });
          if (typeof window !== 'undefined') {
            dispatchAuthTokenUpdated();
          }
          const currentState = useAppStore.getState();
          const committedScope = getCommittedBrokerAccountSessionScope();
          if (currentState.isRefreshing && currentState.isAuthenticated && currentState.accountId && authToken) {
            rememberAccountSession({
              brokerId: committedScope.brokerId,
              serverUrl: committedScope.serverUrl,
              login: currentState.accountId,
              expiresAt: currentState.tokenExpiresAt,
            });
          }
          // FIX: Token refresh must rotate every socket, not only notify API
          // consumers through the browser event.
          if (tokenRotated) emitSessionChange('token_rotation');
        },

        setIsRefreshing: (isRefreshing) => set({ isRefreshing }),

        setInvestorSession: (isInvestorSession) => set((state) => ({
          isInvestorSession: state.isAuthenticated && Boolean(isInvestorSession),
        })),

        setAuthToken: (token) => {
          const previousToken = useAppStore.getState().authToken;
          if (typeof window !== 'undefined') {
            if (token) {
              localStorage.setItem('auth_token', token);
            } else {
              localStorage.removeItem('auth_token');
            }
            dispatchAuthTokenUpdated();
          }
          set({ authToken: token });
          // FIX: The single-token setter participates in the same socket
          // credential lifecycle as the full refresh-token setter.
          if (previousToken !== token) emitSessionChange(token ? 'token_rotation' : 'logout');
        },

        clearAuth: () => {
          abortActiveSessionRequests('logout');
          resetPositionTrackingState();
          clearCachedAccountSessions();
          if (typeof window !== 'undefined') {
            localStorage.removeItem('auth_token');
            localStorage.removeItem('refresh_token');
            localStorage.removeItem('token_expires_at');
            sessionStorage.removeItem('auth_token');
            sessionStorage.removeItem('refresh_token');
            sessionStorage.removeItem('token_expires_at');
            localStorage.removeItem('account_login');
            localStorage.removeItem(WEB_TERMINAL_SSO_SESSION_KEY);
            sessionStorage.removeItem('account_login');
          }
          clearLiveQuotes();
          useSystemJournalStore.getState().resetForSessionChange();
          set({
            isAuthenticated: false,
            isInvestorSession: false,
            accountId: null,
            authToken: null,
            refreshToken: null,
            tokenExpiresAt: null,
            account: null,
            positions: [],
            orders: [],
            trades: [],
            tradeApiStatus: initialState.tradeApiStatus,
          });
          commitBrokerAccountSessionScope({ authenticated: false, accountId: null });
          dispatchAuthTokenUpdated();
          // FIX: ClearAuth is a full session boundary and must invalidate all
          // broker-owned sockets and quote/candle caches.
          emitSessionChange('logout');
        },

        logout: () => {
          abortActiveSessionRequests('logout');
          resetPositionTrackingState();
          clearCachedAccountSessions();
          // Clear local storage items related to auth session only
          if (typeof window !== 'undefined') {
            localStorage.removeItem('auth_token');
            localStorage.removeItem('refresh_token');
            localStorage.removeItem('token_expires_at');
            sessionStorage.removeItem('auth_token');
            sessionStorage.removeItem('refresh_token');
            sessionStorage.removeItem('token_expires_at');
            localStorage.removeItem('account_login');
            localStorage.removeItem(WEB_TERMINAL_SSO_SESSION_KEY);
            sessionStorage.removeItem('account_login');
            localStorage.removeItem('rtx_user');
            // Logout clears tokens only. The remembered login (rtx_saved_username, rtx_last_login)
            // and the saved account list are kept for every kind of logout. Only the explicit
            // "forget" control (removeSavedAccount) removes a saved account or its password.
            // rtx_saved_password is a legacy plaintext credential and is never kept.
            localStorage.removeItem('rtx_saved_password');
            localStorage.removeItem('feed_broker_id');
            sessionStorage.removeItem('feed_broker_id');
            // NOTE: Do NOT remove 'trading-app-storage' — it holds savedAccounts
          }
          // Reset auth state but KEEP savedAccounts for multi-account switching
          clearLiveQuotes();
          useSystemJournalStore.getState().resetForSessionChange();
          set({
            isAuthenticated: false,
            isInvestorSession: false,
            accountId: null,
            authToken: null,
            refreshToken: null,
            tokenExpiresAt: null,
            account: null,
            positions: [],
            orders: [],
            trades: [],
            tradeApiStatus: initialState.tradeApiStatus,
            // savedAccounts intentionally NOT cleared — they persist across logout
          });
          commitBrokerAccountSessionScope({ authenticated: false, accountId: null });
          dispatchAuthTokenUpdated();
          emitSessionChange('logout');
        },

        setTick: (symbol, tick) => set((state) => applyAppTickBatch(state, [[symbol, tick]])),

        setTicksBatch: (ticks) => set((state) => applyAppTickBatch(state, ticks)),

        setTicks: (ticks) => set({ ticks, tickLookup: buildTickLookup(ticks), tickCount: Object.keys(ticks).length, tickCountSource: ticks }),

        setSelectedSymbol: (symbol) => set({ selectedSymbol: symbol }),

        setPositions: (positions, options = {}) =>
          set((state) => {
            const scope = `${state.accountId ?? ''}:${state.authToken ?? ''}`;
            if (scope !== closedPositionScope) {
              closedPositionScope = scope;
              closedPositionTickets.clear();
              confirmedAt.clear();
              touchedAt.clear();
              partialCloseGuard.clear();
              closedBySnapshotTickets.clear();
            }
            for (const ticket of options.closedTickets ?? []) closedPositionTickets.add(Number(ticket));
            while (closedPositionTickets.size > 4096) closedPositionTickets.delete(closedPositionTickets.values().next().value!);
            const removed = new Set(options.removedTickets ?? []);
            const readStartedAt = options.readStartedAt;
            // A complete read that started before the newest committed one is stale: discard it.
            if (readStartedAt !== undefined && readStartedAt < lastCommittedReadStartedAt) return {};
            if (readStartedAt === undefined) {
              // Stream and local writes touch their tickets. A complete read that started
              // earlier must not close a ticket that a newer write has touched.
              const stamp = nextPositionsClock();
              const prevByTicket = options.partialReducedTickets?.length
                ? new Map(state.positions.map((position) => [Number(position.id), position]))
                : null;
              const incomingByTicket = options.partialReducedTickets?.length
                ? new Map(positions.map((position) => [Number(position.id), position]))
                : null;
              // Only the tickets this write concerns: a full-list write does not touch the rest.
              for (const ticket of options.touchedTickets ?? []) {
                touchedAt.set(Number(ticket), stamp);
                closedBySnapshotTickets.delete(Number(ticket));
              }
              for (const ticket of options.partialReducedTickets ?? []) {
                const ticketNum = Number(ticket);
                const nextPos = incomingByTicket?.get(ticketNum);
                const prevPos = prevByTicket?.get(ticketNum);
                const targetVolume = Number(nextPos?.volume ?? nextPos?.quantity ?? 0);
                if (targetVolume > 0) {
                  const existingGuard = partialCloseGuard.get(ticketNum);
                  const baseVersion = existingGuard?.baseVersion
                    ?? (readPositionStateVersion(prevPos?.state_version_text ?? prevPos?.state_version) ?? null);
                  partialCloseGuard.set(ticketNum, {
                    baseVersion,
                    targetVolume,
                    stamp,
                    expiresAt: Date.now() + PARTIAL_CLOSE_GUARD_TTL_MS,
                  });
                }
              }
              for (const ticket of removed) {
                touchedAt.set(ticket, stamp);
                partialCloseGuard.delete(Number(ticket));
              }
              for (const ticket of options.closedTickets ?? []) {
                touchedAt.set(Number(ticket), stamp);
                partialCloseGuard.delete(Number(ticket));
              }
            }
            // Position streams can update on every tick. Index once so a burst
            // of filled orders merges in O(n), instead of doing an O(n) find
            // for every incoming row and blocking the next Buy/Sell click.
            const existingById = new Map(state.positions.map((position) => [position.id, position]));
            const nowMs = Date.now();
            const nextPositions: Position[] = [];
            for (let i = 0; i < positions.length; i += 1) {
              const incoming = positions[i];
              const incomingTicket = Number(incoming.id);
              if (closedPositionTickets.has(incomingTicket) || removed.has(incomingTicket)) continue;
              const existing = existingById.get(incoming.id);
              if (existing && isOlderPositionVersion(incoming, existing)) {
                nextPositions.push(existing);
                continue;
              }
              const guard = partialCloseGuard.get(incomingTicket);
              if (guard) {
                if (guard.expiresAt <= nowMs || (readStartedAt !== undefined && readStartedAt > guard.stamp)) {
                  partialCloseGuard.delete(incomingTicket);
                } else if (existing) {
                  const incomingVer = readPositionStateVersion(incoming.state_version_text ?? incoming.state_version);
                  const isNewerVersion = incomingVer !== null && (
                    guard.baseVersion === null
                    || isOlderPositionVersion({ state_version: guard.baseVersion }, { state_version: incomingVer })
                  );
                  if (isNewerVersion) {
                    partialCloseGuard.delete(incomingTicket);
                  } else {
                    const incomingVol = Number(
                      incoming.volume_lots ?? incoming.lots ?? incoming.volume ?? incoming.quantity ?? 0,
                    );
                    if (incomingVol > guard.targetVolume + 1e-8) {
                      nextPositions.push(existing);
                      continue;
                    }
                  }
                }
              }
              // A row a stream or local write touched after this complete read started is newer than the read's row.
              if (existing && readStartedAt !== undefined) {
                const touched = touchedAt.get(Number(incoming.id));
                if (touched !== undefined && touched > readStartedAt) {
                  nextPositions.push({
                    ...existing,
                    ...(existing.margin === undefined && incoming.margin !== undefined ? {
                      margin: incoming.margin,
                      used_margin: incoming.used_margin ?? incoming.margin,
                      margin_available: incoming.margin_available,
                      hasBackendMargin: incoming.hasBackendMargin,
                    } : {}),
                    ...(existing.hasBackendProfit === false && incoming.hasBackendProfit ? {
                      profit: incoming.profit,
                      unrealizedPnL: incoming.unrealizedPnL,
                      unrealized_pl: incoming.unrealized_pl,
                      hasBackendProfit: true,
                      pnl_available: incoming.pnl_available ?? true,
                    } : {}),
                    ...(existing.hasBackendCurrentPrice === false && incoming.hasBackendCurrentPrice ? {
                      currentPrice: incoming.currentPrice,
                      current_price: incoming.current_price,
                      price_current: incoming.price_current,
                      hasBackendCurrentPrice: true,
                    } : {}),
                  });
                  continue;
                }
              }
              if (!existing) {
                // An admitted ticket is a new row: any close marker it carried is stale.
                closedBySnapshotTickets.delete(Number(incoming.id));
                // Price/P&L deltas can arrive before the authoritative open-
                // position snapshot. Do not expose those sparse records as
                // blank rows; admit the ticket once symbol and volume exist.
                const incomingId = Number(incoming.id);
                const incomingSymbol = String(incoming.symbol ?? '').trim();
                const incomingVol = Number(incoming.volume ?? incoming.quantity ?? 0);
                if (
                  !Number.isFinite(incomingId)
                  || incomingId <= 0
                  || !incomingSymbol
                  || !Number.isFinite(incomingVol)
                  || incomingVol <= 0
                ) {
                  continue;
                }
                nextPositions.push(incoming);
                continue;
              }
              // Fast path: unchanged object reference from a delta batch (common at 10k+ positions).
              if (incoming === existing) {
                nextPositions.push(existing);
                continue;
              }

              // A full update always has non-zero openPrice/open_price and volume/quantity.
              const incomingOpen = Number(incoming.openPrice ?? incoming.open_price ?? 0);
              const incomingVol = Number(incoming.volume ?? incoming.quantity ?? 0);
              const isFullUpdate = incomingOpen > 0 && incomingVol > 0;

              if (isFullUpdate) {
                nextPositions.push({
                  ...existing,
                  ...mergePositionRecord(incoming, existing),
                  symbol: incoming.symbol || existing.symbol,
                  chartEntryPrice: incoming.chartEntryPrice ?? existing.chartEntryPrice,
                  chartEntryTime: incoming.chartEntryTime ?? existing.chartEntryTime,
                });
              } else {
                // Partial P&L or quote updates — preserve all other existing properties!
                const incomingCurPrice = Number(incoming.price_current ?? incoming.currentPrice ?? incoming.current_price ?? 0);
                const hasIncomingProfit = incoming.profit !== undefined || incoming.unrealizedPnL !== undefined || incoming.unrealized_pl !== undefined;
                nextPositions.push({
                  ...existing,
                  currentPrice: incomingCurPrice > 0
                    ? incomingCurPrice
                    : existing.currentPrice,
                  current_price: incomingCurPrice > 0
                    ? incomingCurPrice
                    : existing.current_price,
                  price_current: incomingCurPrice > 0
                    ? incomingCurPrice
                    : (existing.price_current ?? existing.currentPrice),
                  hasBackendCurrentPrice: incomingCurPrice > 0
                    ? true
                    : existing.hasBackendCurrentPrice,
                  unrealizedPnL: incoming.unrealizedPnL !== undefined
                    ? Number(incoming.unrealizedPnL)
                    : (incoming.profit !== undefined ? Number(incoming.profit) : existing.unrealizedPnL),
                  unrealized_pl: incoming.unrealized_pl !== undefined
                    ? Number(incoming.unrealized_pl)
                    : (incoming.profit !== undefined ? Number(incoming.profit) : existing.unrealized_pl),
                  profit: incoming.profit !== undefined ? Number(incoming.profit) : existing.profit,
                  hasBackendProfit: hasIncomingProfit ? true : existing.hasBackendProfit,
                  sl: incoming.sl !== undefined ? Number(incoming.sl) : existing.sl,
                  tp: incoming.tp !== undefined ? Number(incoming.tp) : existing.tp,
                  ...(incoming.sl !== undefined ? { price_sl: Number(incoming.sl) } : {}),
                  ...(incoming.tp !== undefined ? { price_tp: Number(incoming.tp) } : {}),
                  swap: incoming.swap !== undefined ? Number(incoming.swap) : existing.swap,
                  commission: incoming.commission !== undefined ? Number(incoming.commission) : existing.commission,
                  comment: incoming.comment !== undefined ? incoming.comment : existing.comment,
                  state_version: incoming.state_version !== undefined ? incoming.state_version : existing.state_version,
                  state_version_text: incoming.state_version_text !== undefined ? incoming.state_version_text : existing.state_version_text,
                  protection_version: incoming.protection_version !== undefined ? incoming.protection_version : existing.protection_version,
                  ...(incoming.margin !== undefined ? {
                    margin: Number(incoming.margin),
                    used_margin: Number(incoming.used_margin ?? incoming.margin),
                    margin_available: incoming.margin_available ?? true,
                    hasBackendMargin: incoming.hasBackendMargin ?? true,
                  } : {}),
                  time_update: incoming.time_update || existing.time_update,
                  time_create: incoming.time_create || existing.time_create,
                });
              }
            }

            // A P&L packet must not parse/sort the whole persisted history cache.
            // Re-seed after account/broker changes or external state replacement.
            const historyScope = getCommittedBrokerAccountSessionScope();
            const canCompareHistoryLevels = lastHistoryCachePositions === state.positions
              && lastHistoryCacheAccountId === state.accountId
              && lastHistoryCacheScope === historyScope;
            const changedHistoryPositions = canCompareHistoryLevels
              ? nextPositions.filter((position) => hasTradeHistoryPositionLevelChanges(existingById.get(position.id), position))
              : nextPositions;
            rememberTradeHistoryPositionLevels(changedHistoryPositions, state.accountId);
            lastHistoryCachePositions = nextPositions;
            lastHistoryCacheAccountId = state.accountId;
            lastHistoryCacheScope = historyScope;

            // A lagged REST/WS snapshot can omit a fill that the click path
            // already admitted. Keep that ticket on the chart and in Trade
            // until the broker snapshot catches up or the short retention ends.
            // A ticket an earlier snapshot confirmed is not retained when a later
            // authoritative snapshot omits it (see confirmedAt).
            const now = Date.now();
            const nextIds = new Set(nextPositions.map((position) => position.id));
            const retained = new Set<number>();
            const snapshotClosedTickets: number[] = [];
            const keptNewer = new Set<number>();
            let retentionEndsAt = Number.POSITIVE_INFINITY;
            for (const existing of state.positions) {
              if (closedPositionTickets.has(Number(existing.id)) || removed.has(Number(existing.id))) continue;
              if (nextIds.has(existing.id)) continue;
              if (readStartedAt !== undefined) {
                const id = Number(existing.id);
                const touched = touchedAt.get(id);
                if (touched !== undefined && touched > readStartedAt) {
                  // Touched after this read started: the newer stream or local row stays.
                  nextPositions.push(existing);
                  nextIds.add(existing.id);
                  keptNewer.add(existing.id);
                  continue;
                }
                const unconfirmedFill = !confirmedAt.has(id)
                  && isRenderableOpenPosition(existing) && isRetainableOpenPosition(existing, now);
                if (!unconfirmedFill) {
                  // Listed by an earlier complete read (or no longer a fresh fill) and absent now: closed.
                  snapshotClosedTickets.push(id);
                  continue;
                }
              }
              if (!isRenderableOpenPosition(existing) || !isRetainableOpenPosition(existing, now)) continue;
              nextPositions.push(existing);
              nextIds.add(existing.id);
              retained.add(existing.id);
              retentionEndsAt = Math.min(
                retentionEndsAt,
                Date.parse(String(existing.chartEntryTime)) + RECENT_OPEN_POSITION_RETENTION_MS,
              );
            }

            retainedOnlyTickets = retained;
            removed.forEach((ticket) => confirmedAt.delete(Number(ticket)));
            for (const ticket of options.closedTickets ?? []) confirmedAt.delete(Number(ticket));
            if (readStartedAt !== undefined) {
              // This read confirms every ticket it listed. Retention-only fills, rows kept
              // by a newer write, and rows the caller admitted without the read listing
              // them stay unconfirmed.
              const unlisted = new Set(options.unlistedTickets ?? []);
              for (const position of nextPositions) {
                if (!retained.has(position.id) && !keptNewer.has(position.id) && !unlisted.has(Number(position.id))) {
                  confirmedAt.set(Number(position.id), readStartedAt);
                }
              }
              for (const ticket of confirmedAt.keys()) {
                if (!nextIds.has(ticket)) confirmedAt.delete(ticket);
              }
              const expiresAt = now + CLOSED_POSITION_TICKET_TTL_MS;
              for (const ticket of snapshotClosedTickets) {
                confirmedAt.delete(ticket);
                closedBySnapshotTickets.set(ticket, expiresAt);
              }
              // Commit: this read is now the newest. Sweep expired markers and stamps
              // that no later read can need.
              lastCommittedReadStartedAt = readStartedAt;
              positionsAuthoritativeSeq += 1;
              for (const [ticket, until] of closedBySnapshotTickets) {
                if (until <= now) closedBySnapshotTickets.delete(ticket);
              }
              for (const [ticket, stamp] of touchedAt) {
                if (stamp <= readStartedAt) touchedAt.delete(ticket);
              }
            }
            if (snapshotClosedTickets.length > 0) {
              // Ask history for the closed row, the same refresh a missing chart trade requests.
              if (typeof window !== 'undefined') {
                window.setTimeout(() => window.dispatchEvent(new CustomEvent('rtx:refresh-trade-history-requested', {
                  detail: { login: Number.parseInt(String(state.accountId ?? ''), 10) },
                })), 0);
              }
            }
            clearRetentionPruneTimer();
            if (retained.size > 0) {
              const scheduledAccountId = state.accountId;
              const scheduledIsAuthenticated = state.isAuthenticated;
              const scheduledGeneration = getCommittedBrokerAccountSessionGeneration();
              // Re-apply without the retained tickets: any still inside their window
              // are retained again (and rescheduled); expired ones leave the chart.
              const timerHandle = setTimeout(() => {
                if (retentionPruneTimer !== timerHandle) return;
                retentionPruneTimer = null;
                const store = useAppStore.getState();
                if (
                  store.accountId !== scheduledAccountId
                  || store.isAuthenticated !== scheduledIsAuthenticated
                  || getCommittedBrokerAccountSessionGeneration() !== scheduledGeneration
                ) {
                  return;
                }
                store.setPositions(store.positions.filter((position) => !retainedOnlyTickets.has(position.id)));
              }, Math.max(0, retentionEndsAt - now) + 1);
              retentionPruneTimer = timerHandle;
            }

            // Live quotes (services/liveQuotes) price the rows between backend writes. A write that
            // carries new price/profit data (or a new row) is newer than the cached quote of its
            // symbol, so it wins until the next tick arrives (last-arrival-wins, as the former
            // per-tick patch did). Writes that only echo the same values keep the live quote.
            // Quotes of symbols that no open position holds are dropped.
            const heldSymbols = new Set<string>();
            const invalidatedSymbols = new Set<string>();
            for (let i = 0; i < nextPositions.length; i += 1) {
              const next = nextPositions[i];
              const sym = String(next?.symbol ?? '').trim().toUpperCase();
              if (!sym) continue;
              heldSymbols.add(sym);
              if (invalidatedSymbols.has(sym)) continue;
              const prev = existingById.get(next.id);
              if (
                !prev
                || (prev !== next && (
                  next.price_current !== prev.price_current
                  || next.current_price !== prev.current_price
                  || next.currentPrice !== prev.currentPrice
                  || next.profit !== prev.profit
                  || next.unrealizedPnL !== prev.unrealizedPnL
                ))
              ) {
                invalidatedSymbols.add(sym);
                invalidateLiveQuote(sym);
              }
            }
            pruneLiveQuotes(heldSymbols);
            return { positions: nextPositions };
          }),

        setOrders: (orders) => set({ orders }),

        setTrades: (trades) => set({ trades }),

        mergeTrades: (trades, options) => {
          let needsFullRead = false;
          set((state) => {
            const merged = mergeTradeHistory(state.trades, trades, options);
            needsFullRead = merged.needsFullRead;
            return merged.trades === state.trades ? state : { trades: merged.trades };
          });
          return needsFullRead;
        },

        setAccount: (account) => set((state) => {
          const previous = state.account;
          if (account && previous?.publicationToken && account.publicationToken === previous.publicationToken
            && account.metricsScope === previous.metricsScope) {
            // A token-less REST answer newer than the held values (see normalizeAccountMetrics) replaces them.
            if (answerOrder({ asOf: account.metricsAsOf, calculatedAt: account.metricsCalculatedAt, sentAt: account.metricsSentAt }, previous) === true) return { account };
            if (account.currency === previous.currency && account.leverage === previous.leverage) return state;
            return { account: { ...previous, currency: account.currency, leverage: account.leverage } };
          }
          // Unlocked held value: a token-less answer provably older or equal than the held value is dropped.
          // Ordering applies within one metrics scope only; another scope's first value is accepted.
          if (account && previous && !previous.publicationToken && !account.publicationToken
            && (!account.metricsScope || account.metricsScope === previous.metricsScope)
            && answerOrder({ asOf: account.metricsAsOf, calculatedAt: account.metricsCalculatedAt, sentAt: account.metricsSentAt }, previous) === false) return state;
          if (account && previous?.publicationToken
            && (!account.metricsScope || account.metricsScope === previous.metricsScope)
            && (!account.publicationToken || account.publicationToken <= previous.publicationToken)) return state;
          return { account };
        }),

        addSavedAccount: (account) =>
          set((state) => ({ savedAccounts: upsertSavedAccount(state.savedAccounts, account) })),

        removeSavedAccount: async (login, server, identity) => {
          const matches = (account: SavedAccount) => String(account.login) === String(login)
            && (server === undefined || account.server === server)
            && (identity === undefined || ((account.brokerId ?? '') === (identity.brokerId ?? '') && (account.serverUrl ?? '') === (identity.serverUrl ?? '')));
          const accounts = useAppStore.getState().savedAccounts.filter(matches);
          if (accounts.length === 0) return;
          if (accounts.length !== 1) throw new Error('Select one saved account to remove.');
          const { brokerId } = accounts[0];
          if (brokerId) {
            await forgetSavedLoginsForBroker(brokerId, String(login));
            forgetAccountSession({ brokerId, login });
          }
          set(state => ({ savedAccounts: state.savedAccounts.filter(account => !matches(account)) }));
          return brokerId ? 'removed' : 'bookmark-only';
        },

        setActiveAccount: (login) => {
          let accountChanged = false;
          let sessionAuthenticated = false;
          set((state) => {
            const nextAccountId = login.toString();
            accountChanged = state.accountId !== nextAccountId;
            sessionAuthenticated = state.isAuthenticated;
            return {
              accountId: nextAccountId,
              ...(accountChanged ? {
                account: null,
                positions: [],
                orders: [],
                trades: [],
              } : {}),
              savedAccounts: state.savedAccounts.map((a) =>
                a.login === login ? { ...a, lastUsed: Date.now() } : a
              )
            };
          });
          if (accountChanged) resetPositionTrackingState();
          const committedScope = getCommittedBrokerAccountSessionScope();
          commitBrokerAccountSessionScope({
            // FIX: The live store is authoritative here. A stale committed
            // scope must not turn an unauthenticated account selection into a
            // ghost authenticated session.
            authenticated: sessionAuthenticated,
            accountId: sessionAuthenticated ? login.toString() : null,
            brokerId: committedScope.brokerId,
            serverUrl: committedScope.serverUrl,
          });
          // FIX: Notify sockets only after both Zustand and the committed
          // broker/account scope own the new login, and only for a real
          // authenticated identity change. Re-selecting the same account is
          // intentionally silent so it cannot create duplicate reconnects.
          if (accountChanged) clearLiveQuotes();
          if (accountChanged && sessionAuthenticated) emitSessionChange('account_change');
        },

        setChartMaximized: (isMaximized) => set({ isChartMaximized: isMaximized }),

        setChartType: (type) => set({ chartType: type }),

        setTimeframe: (tf) => set({ timeframe: tf }),

        setOrderVolume: (volume) => set({ orderVolume: volume }),

        setWsConnected: (connected) => set({ wsConnected: connected }),

        setTradeApiStatus: (status) =>
          set((state) => ({
            tradeApiStatus: {
              ...state.tradeApiStatus,
              ...status,
            },
          })),

        setLoadingStates: (states) => set(states),

        setBootstrapping: (isBootstrapping, step = '') =>
          set({ isBootstrapping, bootstrapStep: isBootstrapping ? step : '' }),

        reset: () => {
          resetPositionTrackingState();
          clearCachedAccountSessions();
          clearLiveQuotes();
          set((state) => ({ ...initialState, savedAccounts: state.savedAccounts }));
        },
      }),
      {
        name: 'trading-app-storage',
        storage: createJSONStorage(() => (typeof localStorage === 'undefined' ? undefined : dedupedLocalStorage)),
        partialize: (state) => ({
          // ⚠️  isAuthenticated intentionally NOT persisted.
          //     It must always start as false and only become true after
          //     a valid server-side auth check on each app launch.
          accountId: state.accountId,
          selectedSymbol: state.selectedSymbol,
          chartType: state.chartType,
          timeframe: state.timeframe,
          orderVolume: state.orderVolume,
        }),
        merge: (persistedState, currentState) => {
          const persisted = persistedState as Partial<AppState> | undefined;
          clearLegacyCredentialStorage();
          const savedAccounts = readSavedAccounts() ?? sanitizeSavedAccounts(persisted?.savedAccounts);
          persistSavedAccounts(savedAccounts);
          return {
            ...currentState,
            ...persisted,
            savedAccounts,
          };
        },
      }
    ),
    storeDevtoolsOptions('app-store')
  )
);

// Account bookmarks have their own record: frequent quote/settings writes in
// another tab must not overwrite them. Only account-list mutations write it.
useAppStore.subscribe((state, previous) => {
  if (state.savedAccounts !== previous.savedAccounts) persistSavedAccounts(state.savedAccounts);
});
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.storageArea !== localStorage || event.key !== SAVED_ACCOUNTS_STORAGE_KEY) return;
    const savedAccounts = readSavedAccounts() ?? [];
    if (JSON.stringify(savedAccounts) !== JSON.stringify(useAppStore.getState().savedAccounts)) {
      useAppStore.setState({ savedAccounts });
    }
  });
}

// Ticket numbers are only meaningful within one broker/account session. Observe
// both stores: broker ownership may change without changing the account number,
// and token/reset changes may leave the committed broker/account key unchanged.
useAppStore.subscribe((state, previous) => {
  if (
    state.accountId !== previous.accountId
    || state.isAuthenticated !== previous.isAuthenticated
  ) {
    resetPositionTrackingState();
  } else if (state.authToken !== previous.authToken) {
    resetMarkedClosedPositions();
  }
});
onCommittedBrokerAccountSessionScopeChange(resetPositionTrackingState);

/** Apply an immediate partial-close reduction in the store and guard against lagging snapshots. */
export const commitPartialPositionClose = (ticketId: number, remainingVol: number): void => {
  const id = Number(ticketId);
  if (!Number.isSafeInteger(id) || id <= 0 || !(remainingVol > 0)) return;
  const state = useAppStore.getState();
  const current = state.positions;
  let marginDelta = 0;
  const nextPositions = current.map((position) => {
    if (Number(position.id) !== id) return position;
    const prevMargin = Number(position.margin ?? position.used_margin);
    const updated = applyPartialCloseToPosition(position, remainingVol);
    const nextMargin = Number(updated.margin ?? updated.used_margin);
    if (Number.isFinite(prevMargin) && Number.isFinite(nextMargin) && prevMargin > nextMargin) {
      marginDelta += prevMargin - nextMargin;
    }
    return updated;
  });
  state.setPositions(nextPositions, { touchedTickets: [id], partialReducedTickets: [id] });
  if (marginDelta > 0 && state.account && Number.isFinite(state.account.margin)) {
    const nextAccountMargin = Math.max(0, Math.round((state.account.margin - marginDelta) * 1e8) / 1e8);
    const nextFreeMargin = Number.isFinite(state.account.equity)
      ? Math.round((state.account.equity - nextAccountMargin) * 1e8) / 1e8
      : state.account.freeMargin;
    useAppStore.setState({
      account: {
        ...state.account,
        margin: nextAccountMargin,
        freeMargin: nextFreeMargin,
        marginLevel: nextAccountMargin > 0 && Number.isFinite(state.account.equity)
          ? (state.account.equity / nextAccountMargin) * 100
          : 0,
      },
    });
  }
};

// Selector for a single tick
export const useTick = (symbol: string) => useAppStore((state) => {
  return resolveTickFromLookup(state.ticks, state.tickLookup, symbol);
});
