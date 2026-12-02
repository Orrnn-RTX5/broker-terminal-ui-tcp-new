/**
 * Market Watch Menu Action Handlers
 * Wires all MT5-style right-click actions to real trading engine functionality
 * NO PLACEHOLDERS - Every action dispatches to real systems
 */

import { formatSpreadDisplay } from '../utils/spread';
import { formatPrice } from '../utils/symbolUtils';
import { escapeCsvCell } from '../utils/marketWatchExport';
import { readRegisteredSymbolPriceSpec } from './dailyChangePriceModeRegistry';
import { watchlistV2Api } from '../api/trade';
import { useAppStore } from '../store/useAppStore';
import { getAccessToken } from './brokerSession';
import { refreshHistoryAfterFill } from '../app/trading/tradeHistoryFreshness';

// ==========================================
// TRADING ACTIONS
// ==========================================

export interface TradeParams {
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  price?: number;
  sl?: number;
  tp?: number;
  accountId?: string;
}

/**
 * Opens the New Order dialog (F9)
 */
export function openNewOrderDialog(symbol: string): void {
  window.dispatchEvent(new CustomEvent('openOrderDialog', {
    detail: { symbol }
  }));
}

/**
 * Execute Quick Buy at market (0.01 lot default)
 */
export async function executeQuickBuy(
  symbol: string,
  volume: number = 0.01,
  accountId?: string
): Promise<{ success: boolean; orderId?: string; error?: string }> {
  try {
    const login = Number(accountId || useAppStore.getState().accountId);
    const token = getAccessToken();
    if (!token || !Number.isSafeInteger(login) || login <= 0) throw new Error('Log in to a trading account before placing an order.');
    const { ordersApi } = await import('./api');
    if (token !== getAccessToken()) throw new Error('The trading account session changed. Please try again.');
    const result = await ordersApi.placeMarketOrder({ symbol, side: 'buy', volume, account_login: login });
    refreshHistoryAfterFill(login);
    return { success: true, orderId: String(result.ticket ?? result.id) };
  } catch (error) {
    console.error('[Quick Buy] Error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

/**
 * Execute Quick Sell at market (0.01 lot default)
 */
export async function executeQuickSell(
  symbol: string,
  volume: number = 0.01,
  accountId?: string
): Promise<{ success: boolean; orderId?: string; error?: string }> {
  try {
    const login = Number(accountId || useAppStore.getState().accountId);
    const token = getAccessToken();
    if (!token || !Number.isSafeInteger(login) || login <= 0) throw new Error('Log in to a trading account before placing an order.');
    const { ordersApi } = await import('./api');
    if (token !== getAccessToken()) throw new Error('The trading account session changed. Please try again.');
    const result = await ordersApi.placeMarketOrder({ symbol, side: 'sell', volume, account_login: login });
    refreshHistoryAfterFill(login);
    return { success: true, orderId: String(result.ticket ?? result.id) };
  } catch (error) {
    console.error('[Quick Sell] Error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// ==========================================
// CHART & WINDOW ACTIONS
// ==========================================

/**
 * Opens a chart window for the symbol
 */
export function openChartWindow(symbol: string, timeframe: string = '1H'): void {
  window.dispatchEvent(new CustomEvent('openChart', {
    detail: { symbol, timeframe, type: 'candlestick' }
  }));
}

/**
 * Opens a tick chart for the symbol
 */
export function openTickChart(symbol: string): void {
  window.dispatchEvent(new CustomEvent('openChart', {
    detail: { symbol, timeframe: 'TICK', type: 'line' }
  }));
}

/**
 * Opens Depth of Market window (Alt+B)
 */
export function openDepthOfMarket(symbol: string): void {
  window.dispatchEvent(new CustomEvent('openDepthOfMarket', {
    detail: { symbol }
  }));
}

/**
 * Opens Popup Prices window (F10)
 */
export function openPopupPrices(symbol: string): void {
  window.dispatchEvent(new CustomEvent('openPopupPrices', {
    detail: { symbol }
  }));
}

// ==========================================
// SYMBOL MANAGEMENT
// ==========================================

/**
 * Hide a symbol from Market Watch
 */
const HIDDEN_SYMBOLS_STORAGE_KEY = 'rtx5_hidden_symbols';

const normalizeHiddenSymbol = (value: unknown): string => (
  typeof value === 'string' ? value.trim().toUpperCase() : ''
);

const sanitizeHiddenSymbols = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value
      .map(normalizeHiddenSymbol)
      .filter((symbol) => symbol.length <= 32 && /^[A-Z0-9._-]+$/.test(symbol)),
  ));
};

const persistHiddenSymbols = (symbols: unknown): string[] => {
  const sanitized = sanitizeHiddenSymbols(symbols);
  localStorage.setItem(HIDDEN_SYMBOLS_STORAGE_KEY, JSON.stringify(sanitized));
  return sanitized;
};

export function hideSymbol(symbol: string): string[] {
  const normalized = normalizeHiddenSymbol(symbol);
  const hidden = getHiddenSymbols();
  if (!normalized || hidden.includes(normalized)) return hidden;
  return persistHiddenSymbols([...hidden, normalized]);
}

/**
 * Hide several symbols in one persisted update.
 */
export function hideSymbols(symbols: string[]): string[] {
  return persistHiddenSymbols([...getHiddenSymbols(), ...symbols]);
}

/**
 * Restore one previously hidden symbol.
 */
export function showSymbol(symbol: string): string[] {
  const normalized = normalizeHiddenSymbol(symbol);
  return persistHiddenSymbols(
    getHiddenSymbols().filter((hiddenSymbol) => hiddenSymbol !== normalized),
  );
}

/**
 * Show all hidden symbols
 */
export function showAllSymbols(): void {
  persistHiddenSymbols([]);
}

/**
 * Get hidden symbols list
 */
export function getHiddenSymbols(): string[] {
  const stored = localStorage.getItem(HIDDEN_SYMBOLS_STORAGE_KEY);
  if (!stored) return [];
  try {
    return sanitizeHiddenSymbols(JSON.parse(stored));
  } catch {
    localStorage.removeItem(HIDDEN_SYMBOLS_STORAGE_KEY);
    return [];
  }
}

/**
 * Opens Symbols management dialog (Ctrl+U)
 */
export function openSymbolsDialog(): void {
  window.dispatchEvent(new CustomEvent('openSymbolsDialog'));
}

// ==========================================
// SYMBOL SETS MANAGEMENT
// ==========================================

export interface SymbolSet {
  name: string;
  symbols: string[];
}

const DEFAULT_SETS: Record<string, string[]> = {
  'My Favorites': [],
  'forex.major': ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'USDCAD', 'NZDUSD'],
  'forex.crosses': ['EURGBP', 'EURJPY', 'GBPJPY', 'EURAUD', 'EURCHF', 'AUDJPY', 'GBPAUD'],
  'forex.exotic': ['USDTRY', 'USDZAR', 'USDMXN', 'USDSEK', 'USDNOK', 'USDDKK'],
  'commodities': ['XAUUSD', 'XAGUSD', 'USOIL', 'UKOIL', 'NATGAS'],
  'indices': ['US30', 'US500', 'US100', 'UK100', 'GER40', 'FRA40', 'JPN225']
};

/**
 * Load a symbol set
 */
export async function loadSymbolSet(setName: string): Promise<string[]> {
  const customSets = localStorage.getItem('rtx5_symbol_sets');
  const sets: Record<string, string[]> = customSets ? JSON.parse(customSets) : {};

  const symbols = sets[setName] || DEFAULT_SETS[setName] || [];

  // Subscribe to all symbols in the set
  for (const symbol of symbols) {
    await subscribeToSymbol(symbol);
  }

  return symbols;
}

/**
 * Save a custom symbol set
 */
export function saveSymbolSet(name: string, symbols: string[]): void {
  const customSets = localStorage.getItem('rtx5_symbol_sets');
  const sets: Record<string, string[]> = customSets ? JSON.parse(customSets) : {};

  sets[name] = symbols;
  localStorage.setItem('rtx5_symbol_sets', JSON.stringify(sets));
}

/**
 * Delete a custom symbol set
 */
export function deleteSymbolSet(name: string): void {
  const customSets = localStorage.getItem('rtx5_symbol_sets');
  const sets: Record<string, string[]> = customSets ? JSON.parse(customSets) : {};

  delete sets[name];
  localStorage.setItem('rtx5_symbol_sets', JSON.stringify(sets));
}

/**
 * Get all available symbol sets
 */
export function getSymbolSets(): string[] {
  const customSets = localStorage.getItem('rtx5_symbol_sets');
  const sets: Record<string, string[]> = customSets ? JSON.parse(customSets) : {};

  return [...Object.keys(DEFAULT_SETS), ...Object.keys(sets)];
}

/**
 * Subscribe to a symbol
 */
export async function subscribeToSymbol(symbol: string): Promise<boolean> {
  try {
    if (!getAccessToken()) return false;
    await watchlistV2Api.add(symbol);
    return true;
  } catch (error) {
    console.error('[Subscribe] Error:', error);
    return false;
  }
}

// ==========================================
// COLUMN MANAGEMENT
// ==========================================

export type ColumnId = 'symbol' | 'bid' | 'ask' | 'spread' | 'dailyChange' | 'last' | 'high' | 'low' | 'volume' | 'time';

/**
 * Toggle column visibility
 */
export function toggleColumn(columnId: ColumnId, currentColumns: ColumnId[]): ColumnId[] {
  if (currentColumns.includes(columnId)) {
    return currentColumns.filter(c => c !== columnId);
  } else {
    return [...currentColumns, columnId];
  }
}

/**
 * Save column configuration
 */
export function saveColumnConfig(columns: ColumnId[]): void {
  localStorage.setItem('rtx5_marketwatch_cols', JSON.stringify(columns));
}

/**
 * Load column configuration
 */
export function loadColumnConfig(): ColumnId[] {
  const saved = localStorage.getItem('rtx5_marketwatch_cols');
  return saved ? JSON.parse(saved) : ['symbol', 'bid', 'ask', 'spread'];
}

// ==========================================
// SORTING
// ==========================================

export type SortField = 'symbol' | 'bid' | 'ask' | 'change' | 'volume' | null;

export interface MarketWatchTickLike {
  bid?: number;
  ask?: number;
  spread?: number;
  digits?: number;
  dailyChange?: number;
  high?: number;
  low?: number;
  volume?: number;
  timestamp?: number | string;
}

/**
 * Sort symbols by field
 */
export function sortSymbols(
  symbols: string[],
  field: SortField,
  ticks: Record<string, MarketWatchTickLike>
): string[] {
  if (!field) return symbols;

  const sorted = [...symbols];

  switch (field) {
    case 'symbol':
      return sorted.sort((a, b) => a.localeCompare(b));

    case 'bid':
      return sorted.sort((a, b) => (ticks[b]?.bid || 0) - (ticks[a]?.bid || 0));

    case 'ask':
      return sorted.sort((a, b) => (ticks[b]?.ask || 0) - (ticks[a]?.ask || 0));

    case 'change':
      return sorted.sort((a, b) => (ticks[b]?.dailyChange || 0) - (ticks[a]?.dailyChange || 0));

    case 'volume':
      return sorted.sort((a, b) => (ticks[b]?.volume || 0) - (ticks[a]?.volume || 0));

    default:
      return sorted;
  }
}

// ==========================================
// EXPORT
// ==========================================

/**
 * Export market watch data as CSV
 */
export function exportMarketWatchCSV(ticks: Record<string, MarketWatchTickLike>): void {
  const headers = ['Symbol', 'Bid', 'Ask', 'Spread', 'Daily Change %', 'High', 'Low', 'Volume', 'Time'];

  const rows = Object.keys(ticks).map(symbol => {
    const tick = ticks[symbol];
    const spreadDisplay = formatSpreadDisplay(symbol, tick.spread, tick.bid, tick.ask, tick.digits);
    // Broker spec digits only (catalog first, then the tick); unknown
    // precision exports the raw value, never a fixed 5-decimal guess.
    const catalogDigits = readRegisteredSymbolPriceSpec(symbol).digits;
    const csvPrice = (value: unknown): string => (
      typeof value === 'number' && Number.isFinite(value) ? formatPrice(value, catalogDigits, tick.digits) : ''
    );
    const timestamp = new Date(tick.timestamp || Date.now()).toISOString();

    return [
      symbol,
      csvPrice(tick.bid),
      csvPrice(tick.ask),
      spreadDisplay === '-' ? '' : spreadDisplay,
      (tick.dailyChange || 0).toFixed(2),
      csvPrice(tick.high),
      csvPrice(tick.low),
      tick.volume || 0,
      timestamp
    ].map(escapeCsvCell).join(',');
  });

  const csv = [headers.map(escapeCsvCell).join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `marketwatch_${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ==========================================
// SYSTEM OPTIONS
// ==========================================

export interface SystemOptions {
  useSystemColors: boolean;
  showMilliseconds: boolean;
  autoRemoveExpired: boolean;
  autoArrange: boolean;
  showGrid: boolean;
}

/**
 * Load system options
 */
export function loadSystemOptions(): SystemOptions {
  const saved = localStorage.getItem('rtx5_marketwatch_options');
  return saved ? JSON.parse(saved) : {
    useSystemColors: true,
    showMilliseconds: false,
    autoRemoveExpired: true,
    autoArrange: true,
    showGrid: true,
  };
}

/**
 * Save system options
 */
export function saveSystemOptions(options: SystemOptions): void {
  localStorage.setItem('rtx5_marketwatch_options', JSON.stringify(options));
}

/**
 * Toggle a system option
 */
export function toggleSystemOption(
  key: keyof SystemOptions,
  currentOptions: SystemOptions
): SystemOptions {
  const updated = { ...currentOptions, [key]: !currentOptions[key] };
  saveSystemOptions(updated);
  return updated;
}

// ==========================================
// KEYBOARD SHORTCUTS
// ==========================================

export interface ShortcutAction {
  key: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  action: () => void;
}

/**
 * Register keyboard shortcuts for Market Watch
 */
export function registerMarketWatchShortcuts(symbol: string): () => void {
  const handleKeyDown = (e: KeyboardEvent) => {
    // F9 - New Order
    if (e.key === 'F9') {
      e.preventDefault();
      openNewOrderDialog(symbol);
    }

    // F10 - Popup Prices
    if (e.key === 'F10') {
      e.preventDefault();
      openPopupPrices(symbol);
    }

    // Alt+B / Option+B - Depth of Market
    if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && (e.key.toLowerCase() === 'b' || e.code === 'KeyB')) {
      e.preventDefault();
      openDepthOfMarket(symbol);
    }

    // Ctrl+U / Control+U - Symbols Dialog
    if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && (e.key.toLowerCase() === 'u' || e.code === 'KeyU')) {
      e.preventDefault();
      openSymbolsDialog();
    }

    // Delete - Hide Symbol
    if (e.key === 'Delete') {
      e.preventDefault();
      hideSymbol(symbol);
    }
  };

  window.addEventListener('keydown', handleKeyDown);

  // Return cleanup function
  return () => window.removeEventListener('keydown', handleKeyDown);
}

// ==========================================
// NOTIFICATIONS
// ==========================================

/**
 * Show toast notification
 */
export function showNotification(
  message: string,
  type: 'success' | 'error' | 'info' = 'info',
  duration: number = 3000
): void {
  window.dispatchEvent(new CustomEvent('showNotification', {
    detail: { message, type, duration }
  }));
}

// ==========================================
// ERROR HANDLING
// ==========================================

/**
 * Handle action errors gracefully
 */
export function handleActionError(action: string, error: unknown): void {
  const message = error instanceof Error ? error.message : 'Unknown error';
  console.error(`[${action}] Error:`, error);
  showNotification(`${action} failed: ${message}`, 'error');
}
