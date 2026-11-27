/* Copyright (c) 2026 Orrnn */

import { tradingV2Api } from '../../api/trade';
import {
  createTradeOrderUuid,
  getTradeWebSocketClient,
  TradeSocketOrderRejectedError,
  TradeSocketTransportError,
  type TradeWebSocketClient,
} from '../../api/tradeSocket';
import { ORDER_FEEDBACK_EVENT } from '../../contracts/terminalEvents';
import { ordersApi, positionsApi } from '../../services/api';
import { isBinaryTcpOrderEnabled } from '../../services/binaryTcpOrderClient';
import { getChartIndicatorBridge, type OHLCData } from '../../services/indicatorManager';
import { resolveTickFromLookup, useAppStore, type Order } from '../../store/useAppStore';
import { isAutomationAllowed, useSettingsStore } from '../../store/useSettingsStore';
import { useSystemJournalStore } from '../../store/useSystemJournalStore';
import type {
  ModifyPositionRequest,
  PendingOrderType,
  PlaceOrderRequest,
  PlacePendingOrderRequest,
  TradeSide,
} from '../../types/api';
import {
  loadPersistedBotSettings,
  savePersistedBotSettings,
} from './orrnnLocalStorage';
import { decodeAndVerifyRx5Async } from './orrnnRx5Codec';
import type {
  AccountStateInput,
  BarInput,
  OrderIntentAction,
  OrderIntentOutput,
  RuntimeOutputs,
  Rx5Manifest,
  Rx5ManifestInput,
  TickInput,
} from './orrnnTypes';
import { OrrnnAlgoVm } from './orrnnVmCore';

export interface LocalBotLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface LocalAttachedBotState {
  /** Unique key per chart panel + symbol tab: "<contextId>::<SYMBOL>". */
  botKey: string;
  contextId: string;
  scriptId: string;
  name: string;
  manifestTitle: string;
  symbol: string;
  timeframe: string;
  rx5Sha256: string;
  attachedAt: string;
  algoTradingEnabled: boolean;
  allowLiveTrading: boolean;
  visible: boolean;
  allowedTimeframes?: string[];
  inputs: Record<string, number | boolean | string>;
  status: 'running' | 'paused_algo_off' | 'error';
  lastError: string | null;
  lastOrderNote: string | null;
  ordersSubmitted: number;
  ordersBlocked: number;
  ordersRejected: number;
  lastRejectionReason: string | null;
  barsProcessed: number;
  /** Newest-first activity log (capped). */
  logs: LocalBotLogEntry[];
}

export interface LocalAlgoTradeSocketAdapter {
  isReadyForOrders: () => boolean;
  placeOrder: TradeWebSocketClient['placeOrder'];
  closePosition?: TradeWebSocketClient['closePosition'];
  modifyPosition?: TradeWebSocketClient['modifyPosition'];
  placePendingOrder?: TradeWebSocketClient['placePendingOrder'];
  cancelPendingOrder?: TradeWebSocketClient['cancelPendingOrder'];
}

export interface LocalAlgoBinaryOrdersAdapter {
  placeMarketOrder?: typeof ordersApi.placeMarketOrder;
  placePendingOrder?: typeof ordersApi.placePendingOrder;
  cancelOrder?: typeof ordersApi.cancelOrder;
}

export interface LocalAlgoBinaryPositionsAdapter {
  closePosition?: typeof positionsApi.closePosition;
  modifyPosition?: typeof positionsApi.modifyPosition;
}

export interface AttachLocalBotInput {
  contextId: string;
  scriptId: string;
  name: string;
  symbol: string;
  timeframe: string;
  rx5Bytes: Uint8Array;
  rx5Sha256?: string;
  inputs?: Record<string, number | boolean | string>;
  warmupBars?: BarInput[];
  allowLiveTrading?: boolean;
  visible?: boolean;
  allowedTimeframes?: string[];
  persistSettings?: boolean;
}

export interface LocalAlgoRunnerDeps {
  isAlgoEnabled?: () => boolean;
  isBinaryTcpEnabled?: () => boolean;
  binaryOrdersApi?: LocalAlgoBinaryOrdersAdapter;
  binaryPositionsApi?: LocalAlgoBinaryPositionsAdapter;
  tradeSocket?: LocalAlgoTradeSocketAdapter;
  placeOrder?: typeof tradingV2Api.placeOrder;
  placePendingOrder?: typeof tradingV2Api.placePendingOrder;
  closePosition?: typeof tradingV2Api.closePosition;
  modifyPosition?: typeof tradingV2Api.modifyPosition;
  cancelPendingOrder?: typeof tradingV2Api.cancelPendingOrder;
  getAccountLogin?: () => number | null;
  getAccountState?: (symbol: string) => AccountStateInput;
  getOpenPositionsForSymbol?: (symbol: string) => Array<{ ticket: number | string; volume: number; symbol: string; side?: string }>;
  getPendingOrdersForSymbol?: (symbol: string) => Array<{ ticket: number | string; symbol: string }>;
  logJournal?: (level: 'info' | 'warning' | 'error', message: string) => void;
}

interface AttachedBotRecord {
  botKey: string;
  contextId: string;
  vm: OrrnnAlgoVm;
  manifest: Rx5Manifest;
  rx5Bytes: Uint8Array;
  inFlightOrders: Set<Promise<void>>;
  lastOutputs: RuntimeOutputs | null;
  seenAlertCount: number;
  lastTickNotifyAt: number;
  state: LocalAttachedBotState;
  formingBar: BarInput | null;
  lastClosedBar: BarInput | null;
  lastClosedBarTime: number | null;
  orderTimestamps: number[];
  dispatchedBarSignals: Set<string>;
  lastBlockedLogAt: number;
}

const MAX_ORDERS_PER_WINDOW = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;
const BLOCKED_LOG_THROTTLE_MS = 10_000;
const TICK_NOTIFY_THROTTLE_MS = 150;

const ENTRY_ACTIONS = new Set<OrderIntentAction>([
  'buy',
  'sell',
  'buy_limit',
  'sell_limit',
  'buy_stop',
  'sell_stop',
]);

const TIMEFRAME_SECONDS: Record<string, number> = {
  M1: 60,
  '1M': 60,
  M5: 300,
  '5M': 300,
  M15: 900,
  '15M': 900,
  M30: 1800,
  '30M': 1800,
  H1: 3600,
  '1H': 3600,
  H4: 14400,
  '4H': 14400,
  D1: 86400,
  '1D': 86400,
  W1: 604800,
  '1W': 604800,
  MN: 2592000,
  MN1: 2592000,
  '1MN': 2592000,
};

function timeframeToSeconds(tf: string): number {
  const key = String(tf || 'M1').trim().toUpperCase();
  return TIMEFRAME_SECONDS[key] ?? 60;
}

function normalizeSymbolKey(symbol: string | undefined | null): string {
  return String(symbol || '').trim().toUpperCase();
}

const KEY_SEPARATOR = '::';
const MAX_BOT_LOGS = 100;

/** Unique local-bot key per chart panel + symbol tab, so tabs never replace each other. */
export function buildLocalBotKey(contextId: string, symbol: string): string {
  const ctx = String(contextId || '').trim();
  const sepIdx = ctx.lastIndexOf(KEY_SEPARATOR);
  if (sepIdx >= 0) {
    return `${ctx.slice(0, sepIdx)}${KEY_SEPARATOR}${normalizeSymbolKey(ctx.slice(sepIdx + KEY_SEPARATOR.length))}`;
  }
  return `${ctx}${KEY_SEPARATOR}${normalizeSymbolKey(symbol)}`;
}

/** Deterministic magic number per (scriptId, symbol) in 100000..999999 so bot trades are identifiable in History. */
export function deriveLocalBotMagic(scriptId: string, symbol: string): number {
  const seed = `${String(scriptId || '').trim()}::${normalizeSymbolKey(symbol)}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return 100_000 + (hash % 900_000);
}

const BOT_COMMENT_MAX_UTF8_BYTES = 64;
const commentUtf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function normalizeBotOrderComment(raw: string | undefined, fallbackName: string): string | undefined {
  const base = String(raw || fallbackName || '').replace(/\0/g, '').trim();
  if (!base) return undefined;
  if (!commentUtf8Encoder) return base.slice(0, BOT_COMMENT_MAX_UTF8_BYTES);
  if (commentUtf8Encoder.encode(base).byteLength <= BOT_COMMENT_MAX_UTF8_BYTES) return base;
  let out = '';
  let byteLen = 0;
  for (const ch of base) {
    const chLen = commentUtf8Encoder.encode(ch).byteLength;
    if (byteLen + chLen > BOT_COMMENT_MAX_UTF8_BYTES) break;
    out += ch;
    byteLen += chLen;
  }
  return out || undefined;
}

function isRetryableTradeSocketTransportError(err: unknown): boolean {
  if (err instanceof TradeSocketOrderRejectedError) return false;
  if (err instanceof TradeSocketTransportError) return err.retryable;
  return false;
}

function extractFillSummary(result: unknown): { ticket?: number | string; price?: number } {
  if (!result || typeof result !== 'object') return {};
  const root = result as Record<string, unknown>;
  const nested = root.data && typeof root.data === 'object' && !Array.isArray(root.data)
    ? (root.data as Record<string, unknown>)
    : root;
  const rawTicket = nested.position_ticket ?? nested.ticket ?? nested.order_ticket ?? nested.deal_ticket ?? nested.id
    ?? root.position_ticket ?? root.ticket ?? root.order_ticket ?? root.id;
  const ticket = (typeof rawTicket === 'number' && Number.isFinite(rawTicket) && rawTicket > 0)
    || (typeof rawTicket === 'string' && rawTicket.trim().length > 0)
    ? rawTicket
    : undefined;
  const rawPrice = nested.price ?? nested.price_open ?? nested.open_price ?? nested.fill_price
    ?? root.price ?? root.price_open ?? root.open_price ?? root.fill_price;
  const numPrice = typeof rawPrice === 'number' ? rawPrice : Number(rawPrice);
  const price = Number.isFinite(numPrice) && numPrice > 0 ? numPrice : undefined;
  return { ticket, price };
}

function normalizeAllowedTimeframes(allowedTimeframes?: string[]): string[] | undefined {
  if (!Array.isArray(allowedTimeframes) || allowedTimeframes.length === 0) return undefined;
  const cleaned = allowedTimeframes
    .map((tf) => String(tf || '').trim().toUpperCase())
    .filter((tf) => tf.length > 0);
  if (cleaned.length === 0) return undefined;
  return Array.from(new Set(cleaned));
}

function coerceSingleInputValue(
  spec: Rx5ManifestInput,
  raw: number | boolean | string | undefined,
): number | boolean | string {
  const candidate = raw !== undefined ? raw : spec.defval;
  switch (spec.type) {
    case 'int': {
      const parsed = typeof candidate === 'number'
        ? candidate
        : typeof candidate === 'boolean'
          ? (candidate ? 1 : 0)
          : Number(candidate);
      const fallback = typeof spec.defval === 'number' && Number.isFinite(spec.defval)
        ? spec.defval
        : 0;
      let val = Math.round(Number.isFinite(parsed) ? parsed : fallback);
      if (typeof spec.min === 'number' && Number.isFinite(spec.min)) {
        val = Math.max(spec.min, val);
      }
      if (typeof spec.max === 'number' && Number.isFinite(spec.max)) {
        val = Math.min(spec.max, val);
      }
      return Math.round(val);
    }
    case 'float': {
      const parsed = typeof candidate === 'number' ? candidate : Number(candidate);
      const fallback = typeof spec.defval === 'number' && Number.isFinite(spec.defval)
        ? spec.defval
        : 0;
      let val = Number.isFinite(parsed) ? parsed : fallback;
      if (typeof spec.min === 'number' && Number.isFinite(spec.min)) {
        val = Math.max(spec.min, val);
      }
      if (typeof spec.max === 'number' && Number.isFinite(spec.max)) {
        val = Math.min(spec.max, val);
      }
      return val;
    }
    case 'bool': {
      if (typeof candidate === 'boolean') return candidate;
      if (typeof candidate === 'string') {
        const lower = candidate.trim().toLowerCase();
        if (lower === 'true' || lower === '1' || lower === 'yes') return true;
        if (lower === 'false' || lower === '0' || lower === 'no' || lower === '') return false;
      }
      return Boolean(candidate);
    }
    case 'enum': {
      const str = String(candidate ?? spec.defval ?? '');
      if (Array.isArray(spec.options) && spec.options.length > 0) {
        if (spec.options.includes(str)) return str;
        const ci = spec.options.find((opt) => opt.toLowerCase() === str.toLowerCase());
        if (ci !== undefined) return ci;
        const defStr = String(spec.defval ?? '');
        return spec.options.includes(defStr) ? defStr : spec.options[0];
      }
      return str;
    }
    default:
      return String(candidate ?? spec.defval ?? '');
  }
}

function coerceAndMergeInputs(
  manifestInputs: readonly Rx5ManifestInput[] | undefined,
  baseValues?: Record<string, number | boolean | string>,
  overrideValues?: Record<string, number | boolean | string>,
): Record<string, number | boolean | string> {
  const result: Record<string, number | boolean | string> = {};
  const specs = Array.isArray(manifestInputs) ? manifestInputs : [];
  const declaredIds = new Set<string>();

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    declaredIds.add(spec.id);
    let raw: number | boolean | string | undefined;
    if (overrideValues && Object.prototype.hasOwnProperty.call(overrideValues, spec.id)) {
      raw = overrideValues[spec.id];
    } else if (baseValues && Object.prototype.hasOwnProperty.call(baseValues, spec.id)) {
      raw = baseValues[spec.id];
    } else {
      raw = spec.defval;
    }
    result[spec.id] = coerceSingleInputValue(spec, raw);
  }

  if (baseValues) {
    for (const [k, v] of Object.entries(baseValues)) {
      if (!declaredIds.has(k) && (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string')) {
        result[k] = v;
      }
    }
  }
  if (overrideValues) {
    for (const [k, v] of Object.entries(overrideValues)) {
      if (!declaredIds.has(k) && (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string')) {
        result[k] = v;
      }
    }
  }

  return result;
}

function classifyDirectionValue(raw: unknown): 'BUY' | 'SELL' | 'BOTH' | null {
  const norm = String(raw ?? '').trim().toUpperCase();
  if (!norm) return null;
  const hasBuy = norm.includes('BUY') || norm === 'LONG';
  const hasSell = norm.includes('SELL') || norm === 'SHORT';
  if (norm === 'BOTH' || (hasBuy && hasSell)) return 'BOTH';
  if (hasBuy) return 'BUY';
  if (hasSell) return 'SELL';
  return null;
}

function cloneState(state: LocalAttachedBotState): LocalAttachedBotState {
  return {
    ...state,
    inputs: { ...state.inputs },
    ...(state.allowedTimeframes ? { allowedTimeframes: state.allowedTimeframes.slice() } : {}),
    logs: state.logs.slice(),
  };
}

function toEpochSeconds(rawTime: unknown): number {
  const n = Number(rawTime);
  if (!Number.isFinite(n)) return Math.floor(Date.now() / 1000);
  return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
}

function dispatchOrderFeedback(message: string, type: 'success' | 'error'): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(
    new CustomEvent(ORDER_FEEDBACK_EVENT, {
      detail: { message, type },
    }),
  );
}

function resolveWarmupBarsFromBridge(contextId: string): BarInput[] {
  const bridge = getChartIndicatorBridge(contextId);
  if (!bridge) return [];

  const manager = bridge.getIndicatorManager() as unknown as {
    getOHLCData?: () => OHLCData[];
    ohlcData?: OHLCData[];
  } | undefined;
  const rawOhlc = manager?.getOHLCData?.() ?? manager?.ohlcData;
  if (Array.isArray(rawOhlc) && rawOhlc.length > 0) {
    const bars: BarInput[] = [];
    for (let i = 0; i < rawOhlc.length; i++) {
      const candle = rawOhlc[i];
      const timeSec = toEpochSeconds(candle?.time);
      if (!Number.isFinite(timeSec)) continue;
      bars.push({
        time: timeSec,
        open: Number(candle.open),
        high: Number(candle.high),
        low: Number(candle.low),
        close: Number(candle.close),
        volume: Number(candle.volume ?? 0),
        barIndex: i,
        isBarClosed: true,
        isRealtime: false,
      });
    }
    return bars;
  }

  const host = bridge.getOrrnnHost?.() as unknown as {
    getBars?: () => readonly BarInput[];
    bars?: readonly BarInput[];
  } | undefined;
  const hostBars = host?.getBars?.() ?? host?.bars;
  return Array.isArray(hostBars) ? hostBars.slice() : [];
}

function defaultGetAccountLogin(): number | null {
  const raw = useAppStore.getState().accountId;
  if (!raw) return null;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function defaultGetAccountState(symbol: string): AccountStateInput {
  const appState = useAppStore.getState();
  const target = normalizeSymbolKey(symbol);
  const matching = appState.positions.filter((pos) => normalizeSymbolKey(pos.symbol) === target);

  let positionSize = 0;
  let weightedPriceSum = 0;
  let totalAbsVol = 0;
  let positionPnl = 0;

  for (let i = 0; i < matching.length; i++) {
    const pos = matching[i];
    const vol = Number(pos.volume ?? pos.quantity ?? 0);
    const absVol = Math.abs(vol);
    const openPrice = Number(pos.openPrice ?? pos.open_price ?? pos.price_open ?? 0);
    const pnl = Number(pos.unrealizedPnL ?? pos.unrealized_pl ?? pos.profit ?? 0);
    const isSell = String(pos.side || '').trim().toUpperCase() === 'SELL';

    if (Number.isFinite(absVol) && absVol > 0) {
      positionSize += isSell ? -absVol : absVol;
      totalAbsVol += absVol;
      if (Number.isFinite(openPrice) && openPrice > 0) {
        weightedPriceSum += openPrice * absVol;
      }
    }
    if (Number.isFinite(pnl)) {
      positionPnl += pnl;
    }
  }

  const rawBalance = Number(appState.account?.balance ?? 0);
  const balance = Number.isFinite(rawBalance) ? rawBalance : 0;
  const rawEquity = Number(appState.account?.equity ?? balance);
  const equity = Number.isFinite(rawEquity) ? rawEquity : balance;
  const rawMargin = Number(appState.account?.margin ?? 0);
  const margin = Number.isFinite(rawMargin) ? rawMargin : 0;
  const rawCamelFreeMargin = Number(appState.account?.freeMargin);
  const rawSnakeFreeMargin = Number(
    (appState.account as { free_margin?: number } | null)?.free_margin,
  );
  let freeMargin = Number.isFinite(rawCamelFreeMargin)
    ? rawCamelFreeMargin
    : Number.isFinite(rawSnakeFreeMargin)
      ? rawSnakeFreeMargin
      : 0;
  if ((!Number.isFinite(freeMargin) || freeMargin <= 0) && Number.isFinite(rawSnakeFreeMargin) && rawSnakeFreeMargin > 0) {
    freeMargin = rawSnakeFreeMargin;
  }
  if ((!Number.isFinite(freeMargin) || freeMargin <= 0) && equity > 0) {
    freeMargin = Math.max(0, equity - margin);
  }

  return {
    balance,
    equity,
    freeMargin: Number.isFinite(freeMargin) ? freeMargin : 0,
    margin,
    positionSize,
    positionAvgPrice: totalAbsVol > 0 ? weightedPriceSum / totalAbsVol : 0,
    positionPnl,
    positionCount: matching.length,
  };
}

function defaultGetOpenPositionsForSymbol(
  symbol: string,
): Array<{ ticket: number | string; volume: number; symbol: string; side?: string }> {
  const target = normalizeSymbolKey(symbol);
  return useAppStore.getState().positions
    .filter((pos) => normalizeSymbolKey(pos.symbol) === target)
    .map((pos) => ({
      ticket: pos.id,
      volume: Number(pos.volume ?? pos.quantity ?? 0),
      symbol: pos.symbol,
      side: pos.side,
    }));
}

function defaultGetPendingOrdersForSymbol(symbol: string): Array<{ ticket: number | string; symbol: string }> {
  const target = normalizeSymbolKey(symbol);
  const state = useAppStore.getState() as unknown as { pendingOrders?: Order[]; orders?: Order[] };
  const rows = state.pendingOrders ?? state.orders ?? [];
  return rows
    .filter((ord) => (
      normalizeSymbolKey(ord.symbol) === target
      && (!ord.status || ord.status === 'PENDING')
    ))
    .map((ord) => ({
      ticket: (ord as unknown as { ticket?: number | string }).ticket ?? ord.id,
      symbol: ord.symbol,
    }));
}

function defaultLogJournal(level: 'info' | 'warning' | 'error', message: string): void {
  const formatted = level === 'info' ? message : `[${level.toUpperCase()}] ${message}`;
  useSystemJournalStore.getState().addLog('Trade', formatted, 'Orrnn Algo');
}

export class LocalAlgoRunnerManager {
  private readonly bots = new Map<string, AttachedBotRecord>();
  private readonly listeners = new Set<() => void>();
  private deps: LocalAlgoRunnerDeps;
  private unsubAppStore: (() => void) | null = null;
  private unsubSettingsStore: (() => void) | null = null;

  constructor(deps: LocalAlgoRunnerDeps = {}) {
    this.deps = { ...deps };
  }

  private isAlgoEnabled(): boolean {
    if (this.deps.isAlgoEnabled) {
      return Boolean(this.deps.isAlgoEnabled());
    }
    return isAutomationAllowed(useSettingsStore.getState().automation);
  }

  private getAccountLogin(): number | null {
    return this.deps.getAccountLogin ? this.deps.getAccountLogin() : defaultGetAccountLogin();
  }

  private getAccountState(symbol: string): AccountStateInput {
    return this.deps.getAccountState ? this.deps.getAccountState(symbol) : defaultGetAccountState(symbol);
  }

  private getOpenPositionsForSymbol(
    symbol: string,
  ): Array<{ ticket: number | string; volume: number; symbol: string; side?: string }> {
    return this.deps.getOpenPositionsForSymbol
      ? this.deps.getOpenPositionsForSymbol(symbol)
      : defaultGetOpenPositionsForSymbol(symbol);
  }

  private getPendingOrdersForSymbol(symbol: string): Array<{ ticket: number | string; symbol: string }> {
    return this.deps.getPendingOrdersForSymbol
      ? this.deps.getPendingOrdersForSymbol(symbol)
      : defaultGetPendingOrdersForSymbol(symbol);
  }

  private logJournal(level: 'info' | 'warning' | 'error', message: string): void {
    if (this.deps.logJournal) {
      this.deps.logJournal(level, message);
      return;
    }
    defaultLogJournal(level, message);
  }

  /** Writes to the terminal Journal and to the bot's own activity log. */
  private botLog(bot: AttachedBotRecord, level: 'info' | 'warning' | 'error', message: string): void {
    bot.state.logs.unshift({
      id: `${bot.botKey}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      level: level === 'warning' ? 'warn' : level,
      message,
    });
    if (bot.state.logs.length > MAX_BOT_LOGS) {
      bot.state.logs.length = MAX_BOT_LOGS;
    }
    this.logJournal(level, message);
  }

  private captureOutputsAndAlerts(bot: AttachedBotRecord, forwardAlerts = true): boolean {
    const outputs = bot.vm.getOutputs();
    bot.lastOutputs = outputs;
    if (!forwardAlerts) {
      bot.seenAlertCount = outputs.alerts.length;
      return false;
    }
    if (outputs.alerts.length < bot.seenAlertCount) {
      bot.seenAlertCount = outputs.alerts.length;
    }
    let forwarded = false;
    for (let i = bot.seenAlertCount; i < outputs.alerts.length; i++) {
      const alert = outputs.alerts[i];
      const title = alert.title || bot.state.name;
      const message = alert.message || '';
      this.botLog(bot, 'info', `[ALERT] ${title}: ${message}`);
      forwarded = true;
    }
    bot.seenAlertCount = outputs.alerts.length;
    return forwarded;
  }

  private resolveBots(contextIdOrKey: string, symbol?: string): AttachedBotRecord[] {
    const raw = String(contextIdOrKey || '').trim();
    if (symbol) {
      const exact = this.bots.get(buildLocalBotKey(raw, symbol));
      return exact ? [exact] : [];
    }
    const direct = this.bots.get(raw);
    if (direct) return [direct];
    return Array.from(this.bots.values()).filter((bot) => bot.contextId === raw);
  }

  private resolveOne(contextIdOrKey: string, symbol?: string): AttachedBotRecord | undefined {
    return this.resolveBots(contextIdOrKey, symbol)[0];
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getAttachedBot(contextIdOrKey: string, symbol?: string): LocalAttachedBotState | null {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    return bot ? cloneState(bot.state) : null;
  }

  getBotForChart(contextIdOrKey: string, symbol?: string): LocalAttachedBotState | null {
    return this.getAttachedBot(contextIdOrKey, symbol);
  }

  getBotOutputs(contextIdOrKey: string, symbol?: string): RuntimeOutputs | null {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    if (!bot) return null;
    if (!bot.state.visible) return null;
    if (
      bot.state.allowedTimeframes
      && bot.state.allowedTimeframes.length > 0
      && !bot.state.allowedTimeframes.includes(bot.state.timeframe)
    ) {
      return null;
    }
    return bot.lastOutputs ?? null;
  }

  getBotManifest(contextIdOrKey: string, symbol?: string): Rx5Manifest | null {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    return bot?.manifest ?? null;
  }

  getBotInputs(
    contextIdOrKey: string,
    symbol?: string,
  ): Record<string, number | boolean | string> | null {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    return bot ? { ...bot.state.inputs } : null;
  }

  getBotRx5Bytes(contextIdOrKey: string, symbol?: string): Uint8Array | null {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    return bot ? new Uint8Array(bot.rx5Bytes) : null;
  }

  checkUnsafeInputChanges(
    contextIdOrKey: string,
    nextInputs: Record<string, number | boolean | string>,
    symbol?: string,
  ): { unsafe: boolean; reasons: string[]; openPositionsCount: number } {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    if (!bot) {
      return { unsafe: false, reasons: [], openPositionsCount: 0 };
    }

    const botSymbol = bot.state.symbol;
    const openPositions = this.getOpenPositionsForSymbol(botSymbol);
    const accountState = this.getAccountState(botSymbol);
    const openPositionsCount = Math.max(
      openPositions.length,
      Math.max(0, Math.round(Number(accountState.positionCount) || 0)),
      Math.abs(Number(accountState.positionSize) || 0) > 0 ? 1 : 0,
    );

    if (openPositionsCount <= 0) {
      return { unsafe: false, reasons: [], openPositionsCount: 0 };
    }

    const coercedNext = coerceAndMergeInputs(bot.manifest.inputs, bot.state.inputs, nextInputs);
    const totalPosLots = openPositions.reduce(
      (sum, pos) => sum + (Number.isFinite(pos.volume) ? Math.abs(pos.volume) : 0),
      0,
    );
    const totalOpenLots = Math.max(totalPosLots, Math.abs(Number(accountState.positionSize) || 0));

    let hasOpenBuy = false;
    let hasOpenSell = false;
    for (const pos of openPositions) {
      const side = String(pos.side || '').trim().toUpperCase();
      if (side === 'BUY') hasOpenBuy = true;
      else if (side === 'SELL') hasOpenSell = true;
    }
    if (!hasOpenBuy && !hasOpenSell) {
      if ((accountState.positionSize || 0) > 0) hasOpenBuy = true;
      else if ((accountState.positionSize || 0) < 0) hasOpenSell = true;
    }

    const specsById = new Map<string, Rx5ManifestInput>();
    for (const spec of bot.manifest.inputs ?? []) {
      specsById.set(spec.id, spec);
    }

    const candidateIds = new Set<string>([
      ...Object.keys(bot.state.inputs),
      ...Object.keys(coercedNext),
    ]);
    const reasons: string[] = [];

    for (const id of candidateIds) {
      const spec = specsById.get(id);
      const title = spec?.title || id;
      const label = spec?.title || id;
      const prevVal = bot.state.inputs[id] ?? spec?.defval;
      const nextVal = coercedNext[id] ?? spec?.defval;

      if (/side|direction/i.test(id) || /side|direction/i.test(title)) {
        const prevDir = classifyDirectionValue(prevVal);
        const nextDir = classifyDirectionValue(nextVal);
        const flippedBuySell =
          (prevDir === 'BUY' && nextDir === 'SELL')
          || (prevDir === 'SELL' && nextDir === 'BUY');
        const conflictsOpenSide =
          (hasOpenBuy && nextDir === 'SELL')
          || (hasOpenSell && nextDir === 'BUY');
        if (prevVal !== nextVal && (flippedBuySell || conflictsOpenSide)) {
          reasons.push(
            `Changing "${label}" from "${String(prevVal)}" to "${String(nextVal)}" while ${openPositionsCount} open position(s) exist on ${botSymbol} is unsafe`,
          );
        }
      }

      if (/max.*level|max.*lot|max.*position/i.test(id) || /max.*level|max.*lot|max.*position/i.test(title)) {
        const prevNum = Number(prevVal);
        const nextNum = Number(nextVal);
        if (Number.isFinite(nextNum) && (!Number.isFinite(prevNum) || nextNum < prevNum)) {
          const isLotCap = /lot/i.test(id) || /lot/i.test(title);
          if (isLotCap) {
            if (totalOpenLots > 0 && nextNum < totalOpenLots) {
              reasons.push(
                `Lowering "${label}" to ${nextNum} is below current open exposure (${totalOpenLots} lots) on ${botSymbol}`,
              );
            }
          } else if (nextNum < openPositionsCount) {
            reasons.push(
              `Lowering "${label}" to ${nextNum} is below current open positions (${openPositionsCount}) on ${botSymbol}`,
            );
          }
        }
      }
    }

    return {
      unsafe: reasons.length > 0,
      reasons,
      openPositionsCount,
    };
  }

  async updateBotInputs(
    contextIdOrKey: string,
    nextInputs: Record<string, number | boolean | string>,
    options?: {
      symbol?: string;
      allowLiveTrading?: boolean;
      visible?: boolean;
      allowedTimeframes?: string[];
      forceApplyWithOpenPositions?: boolean;
    },
  ): Promise<{
    ok: boolean;
    state?: LocalAttachedBotState;
    error?: string;
    unsafeReasons?: string[];
    openPositionsCount?: number;
  }> {
    const record = this.resolveOne(contextIdOrKey, options?.symbol);
    if (!record) {
      return { ok: false, error: 'Bot not attached' };
    }

    const safety = this.checkUnsafeInputChanges(record.botKey, nextInputs);
    if (safety.unsafe && !options?.forceApplyWithOpenPositions) {
      return {
        ok: false,
        error: safety.reasons.join('; '),
        unsafeReasons: safety.reasons,
        openPositionsCount: safety.openPositionsCount,
      };
    }

    if (record.inFlightOrders.size > 0) {
      await Promise.allSettled(Array.from(record.inFlightOrders));
    }

    if (this.bots.get(record.botKey) !== record) {
      return { ok: false, error: 'Bot not attached' };
    }

    const mergedInputs = coerceAndMergeInputs(record.manifest.inputs, record.state.inputs, nextInputs);
    const vm = new OrrnnAlgoVm();
    try {
      vm.setInputOverrides(mergedInputs);
      const handle = await vm.loadRx5(record.rx5Bytes, undefined, { allowServerOnly: true });

      if (this.bots.get(record.botKey) !== record) {
        vm.dispose();
        return { ok: false, error: 'Bot not attached' };
      }

      vm.setAccountState(this.getAccountState(record.state.symbol));

      const bridgeBars = resolveWarmupBarsFromBridge(record.contextId);
      const rawWarmup = bridgeBars.length > 0
        ? bridgeBars
        : record.lastClosedBar
          ? [record.lastClosedBar]
          : [];
      const sortedWarmup = rawWarmup
        .map((bar) => ({ ...bar, time: toEpochSeconds(bar.time) }))
        .sort((a, b) => a.time - b.time);

      for (let i = 0; i < sortedWarmup.length; i++) {
        const bar: BarInput = {
          ...sortedWarmup[i],
          barIndex: i,
          isBarClosed: true,
          isRealtime: false,
        };
        const stepRes = vm.stepBar(bar);
        if (!stepRes.ok) {
          throw new Error(stepRes.error?.message ?? 'Algo warmup replay failed');
        }
      }

      if (record.formingBar) {
        const lastReplayTime = sortedWarmup.length > 0 ? sortedWarmup[sortedWarmup.length - 1].time : -1;
        if (record.formingBar.time >= lastReplayTime) {
          const seedRes = vm.stepBar({
            ...record.formingBar,
            barIndex: undefined,
            isBarClosed: false,
            isRealtime: false,
          });
          if (!seedRes.ok) {
            throw new Error(seedRes.error?.message ?? 'Algo forming-bar replay failed');
          }
        }
      }

      // Warmup replay must never emit duplicate live orders.
      vm.drainOrderIntents();

      const oldVm = record.vm;
      record.vm = vm;
      record.manifest = handle.manifest;
      oldVm.dispose();

      record.state.inputs = { ...mergedInputs };
      if (options?.allowLiveTrading !== undefined) {
        const nextAllow = Boolean(options.allowLiveTrading);
        if (record.state.allowLiveTrading && !nextAllow) {
          record.lastBlockedLogAt = 0;
        }
        record.state.allowLiveTrading = nextAllow;
      }
      if (options?.visible !== undefined) {
        record.state.visible = Boolean(options.visible);
      }
      if (options?.allowedTimeframes !== undefined) {
        record.state.allowedTimeframes = normalizeAllowedTimeframes(options.allowedTimeframes);
      }

      this.captureOutputsAndAlerts(record, false);

      savePersistedBotSettings({
        scriptId: record.state.scriptId,
        symbol: record.state.symbol,
        timeframe: record.state.timeframe,
        inputs: record.state.inputs,
        allowLiveTrading: record.state.allowLiveTrading,
        visible: record.state.visible,
        ...(record.state.allowedTimeframes && record.state.allowedTimeframes.length > 0
          ? { allowedTimeframes: record.state.allowedTimeframes }
          : {}),
        updatedAt: new Date().toISOString(),
      });

      this.botLog(record, 'info', 'Updated strategy inputs (no recompile)');
      this.notify();
      return { ok: true, state: cloneState(record.state) };
    } catch (err) {
      vm.dispose();
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }
  }

  listAttachedBots(): LocalAttachedBotState[] {
    return Array.from(this.bots.values(), (bot) => cloneState(bot.state));
  }

  private ensureStoreSubscriptions(): void {
    if (this.unsubAppStore || this.unsubSettingsStore) return;

    this.unsubSettingsStore = useSettingsStore.subscribe((state, prevState) => {
      if (this.bots.size === 0) return;
      const prevEnabled = isAutomationAllowed(prevState.automation);
      const nextEnabled = isAutomationAllowed(state.automation);
      const effectiveEnabled = this.deps.isAlgoEnabled ? this.isAlgoEnabled() : nextEnabled;

      let changed = false;
      const toggleNote = `Algo Trading toggled ${effectiveEnabled ? 'ON' : 'OFF'}`;
      for (const bot of this.bots.values()) {
        if (bot.state.algoTradingEnabled !== effectiveEnabled || prevEnabled !== nextEnabled) {
          bot.state.algoTradingEnabled = effectiveEnabled;
          if (bot.state.status !== 'error') {
            bot.state.status = effectiveEnabled ? 'running' : 'paused_algo_off';
          }
          bot.state.logs.unshift({
            id: `${bot.botKey}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            timestamp: new Date().toISOString(),
            level: effectiveEnabled ? 'info' : 'warn',
            message: effectiveEnabled ? `${toggleNote} — bot can now take trades` : `${toggleNote} — bot paused (orders blocked)`,
          });
          if (bot.state.logs.length > MAX_BOT_LOGS) bot.state.logs.length = MAX_BOT_LOGS;
          changed = true;
        }
      }
      if (changed) {
        this.logJournal(effectiveEnabled ? 'info' : 'warning', toggleNote);
        this.notify();
      }
    });

    this.unsubAppStore = useAppStore.subscribe((state, prevState) => {
      if (this.bots.size === 0) return;

      if (state.account !== prevState.account || state.positions !== prevState.positions) {
        for (const bot of this.bots.values()) {
          bot.vm.setAccountState(this.getAccountState(bot.state.symbol));
        }
      }

      if (state.ticks !== prevState.ticks) {
        for (const bot of this.bots.values()) {
          const nextTick =
            resolveTickFromLookup(state.ticks, state.tickLookup, bot.state.symbol)
            ?? state.ticks[bot.state.symbol];
          if (!nextTick) continue;

          const prevTick =
            resolveTickFromLookup(prevState.ticks, prevState.tickLookup, bot.state.symbol)
            ?? prevState.ticks[bot.state.symbol];
          const nextTs = Number(nextTick.sourceTimestamp ?? nextTick.timestamp ?? 0);
          const prevTs = prevTick ? Number(prevTick.sourceTimestamp ?? prevTick.timestamp ?? 0) : -1;
          const changed =
            !prevTick
            || (nextTick !== prevTick && (
              nextTick.bid !== prevTick.bid
              || nextTick.ask !== prevTick.ask
              || nextTs !== prevTs
            ));

          if (changed) {
            void this.feedTick(bot.botKey, {
              time: toEpochSeconds(nextTs || Date.now()),
              bid: nextTick.bid,
              ask: nextTick.ask,
              volume: nextTick.volume ?? 0,
            });
          }
        }
      }
    });
  }

  private teardownStoreSubscriptionsIfEmpty(): void {
    if (this.bots.size > 0) return;
    this.unsubAppStore?.();
    this.unsubAppStore = null;
    this.unsubSettingsStore?.();
    this.unsubSettingsStore = null;
  }

  async attachBot(input: AttachLocalBotInput): Promise<LocalAttachedBotState> {
    const vm = new OrrnnAlgoVm();
    try {
      const symbol = input.symbol.trim();
      const timeframe = String(input.timeframe || 'M1').trim().toUpperCase() || 'M1';
      const rx5Copy = new Uint8Array(input.rx5Bytes);

      const decoded = await decodeAndVerifyRx5Async(rx5Copy, { rejectServerOnly: false });
      const persisted = loadPersistedBotSettings(input.scriptId, symbol);
      const mergedInputs = coerceAndMergeInputs(
        decoded.manifest.inputs,
        input.inputs === undefined ? persisted?.inputs : undefined,
        input.inputs,
      );

      const allowLiveTrading = input.allowLiveTrading ?? persisted?.allowLiveTrading ?? true;
      const visible = input.visible ?? persisted?.visible ?? true;
      const allowedTimeframes = input.allowedTimeframes !== undefined
        ? normalizeAllowedTimeframes(input.allowedTimeframes)
        : normalizeAllowedTimeframes(persisted?.allowedTimeframes);

      if (Object.keys(mergedInputs).length > 0) {
        vm.setInputOverrides(mergedInputs);
      }

      const handle = await vm.loadRx5(rx5Copy, undefined, { allowServerOnly: true });

      vm.setAccountState(this.getAccountState(symbol));

      const rawWarmup = input.warmupBars
        ? input.warmupBars.slice()
        : resolveWarmupBarsFromBridge(input.contextId);
      const sortedWarmup = rawWarmup
        .map((bar) => ({ ...bar, time: toEpochSeconds(bar.time) }))
        .sort((a, b) => a.time - b.time);

      let lastClosedBar: BarInput | null = null;
      let lastClosedBarTime: number | null = null;

      for (let i = 0; i < sortedWarmup.length; i++) {
        const bar: BarInput = {
          ...sortedWarmup[i],
          barIndex: i,
          isBarClosed: true,
          isRealtime: false,
        };
        const stepRes = vm.stepBar(bar);
        if (!stepRes.ok) {
          throw new Error(stepRes.error?.message ?? 'Algo warmup failed');
        }
        lastClosedBar = bar;
        lastClosedBarTime = bar.time;
      }

      // Discard historical order intents produced during warmup replay.
      vm.drainOrderIntents();

      const botKey = buildLocalBotKey(input.contextId, symbol);
      const previous = this.bots.get(botKey);
      if (previous) {
        previous.vm.dispose();
        this.bots.delete(botKey);
      }

      const algoTradingEnabled = this.isAlgoEnabled();
      const manifestTitle = (handle.manifest.title || '').trim() || (input.name || '').trim() || 'Orrnn Algo';
      const trimmedInputName = (input.name || '').trim();
      const resolvedName = trimmedInputName && !/^untitled\b/i.test(trimmedInputName)
        ? trimmedInputName
        : manifestTitle;

      const state: LocalAttachedBotState = {
        botKey,
        contextId: input.contextId,
        scriptId: input.scriptId,
        name: resolvedName,
        manifestTitle,
        symbol,
        timeframe,
        rx5Sha256: input.rx5Sha256 || handle.sha256,
        attachedAt: new Date().toISOString(),
        algoTradingEnabled,
        allowLiveTrading,
        visible,
        ...(allowedTimeframes ? { allowedTimeframes } : {}),
        inputs: { ...mergedInputs },
        status: algoTradingEnabled ? 'running' : 'paused_algo_off',
        lastError: null,
        lastOrderNote: null,
        ordersSubmitted: 0,
        ordersBlocked: 0,
        ordersRejected: 0,
        lastRejectionReason: null,
        barsProcessed: sortedWarmup.length,
        logs: [],
      };

      const record: AttachedBotRecord = {
        botKey,
        contextId: input.contextId,
        vm,
        manifest: handle.manifest,
        rx5Bytes: rx5Copy,
        inFlightOrders: new Set<Promise<void>>(),
        lastOutputs: null,
        seenAlertCount: 0,
        lastTickNotifyAt: 0,
        state,
        formingBar: null,
        lastClosedBar,
        lastClosedBarTime,
        orderTimestamps: [],
        dispatchedBarSignals: new Set<string>(),
        lastBlockedLogAt: 0,
      };

      this.captureOutputsAndAlerts(record, false);
      this.bots.set(botKey, record);
      this.ensureStoreSubscriptions();

      if (input.persistSettings !== false) {
        savePersistedBotSettings({
          scriptId: state.scriptId,
          symbol: state.symbol,
          timeframe: state.timeframe,
          inputs: state.inputs,
          allowLiveTrading: state.allowLiveTrading,
          visible: state.visible,
          ...(state.allowedTimeframes && state.allowedTimeframes.length > 0
            ? { allowedTimeframes: state.allowedTimeframes }
            : {}),
          updatedAt: new Date().toISOString(),
        });
      }

      const attachNote = `Attached Algo "${state.name}" on ${state.symbol} (${state.timeframe})`;
      this.botLog(record, 'info', attachNote);
      if (!algoTradingEnabled) {
        this.botLog(record, 'warning', 'Algo Trading is OFF — click "Algo Trading" in the top toolbar to allow trades');
      }
      dispatchOrderFeedback(
        algoTradingEnabled ? attachNote : `${attachNote} — Algo Trading OFF`,
        'success',
      );
      this.notify();
      return cloneState(state);
    } catch (err) {
      vm.dispose();
      this.teardownStoreSubscriptionsIfEmpty();
      throw err;
    }
  }

  /**
   * Detach a local bot. With `symbol`, detaches only that chart tab's bot; with an exact
   * bot key, detaches that bot; with a bare panel contextId, detaches every bot on the panel.
   */
  detachBot(contextIdOrKey: string, symbol?: string): boolean {
    const targets = this.resolveBots(contextIdOrKey, symbol);
    if (targets.length === 0) return false;
    for (const bot of targets) {
      bot.vm.dispose();
      this.bots.delete(bot.botKey);
      this.logJournal('info', `Detached Algo "${bot.state.name}" from ${bot.state.symbol} (${bot.state.timeframe})`);
    }
    this.teardownStoreSubscriptionsIfEmpty();
    this.notify();
    return true;
  }

  /** Detach every bot attached to any symbol tab of a chart panel (used when the panel closes). */
  detachBotsForPanel(contextId: string): number {
    const raw = String(contextId || '').trim();
    const targets = Array.from(this.bots.values()).filter((bot) => bot.contextId === raw);
    if (targets.length === 0) return 0;
    for (const bot of targets) {
      bot.vm.dispose();
      this.bots.delete(bot.botKey);
      this.logJournal('info', `Detached Algo "${bot.state.name}" from ${bot.state.symbol} (${bot.state.timeframe})`);
    }
    this.teardownStoreSubscriptionsIfEmpty();
    this.notify();
    return targets.length;
  }

  detachAll(): void {
    if (this.bots.size === 0) {
      this.teardownStoreSubscriptionsIfEmpty();
      return;
    }
    for (const bot of this.bots.values()) {
      bot.vm.dispose();
    }
    this.bots.clear();
    this.teardownStoreSubscriptionsIfEmpty();
    this.notify();
  }

  dispose(): void {
    this.detachAll();
    this.listeners.clear();
  }

  feedBar(contextIdOrKey: string, bar: BarInput, symbol?: string): Promise<void> {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    if (!bot) return Promise.resolve();

    bot.vm.setAccountState(this.getAccountState(bot.state.symbol));
    const normalizedTime = toEpochSeconds(bar.time);
    const normalizedBar: BarInput = { ...bar, time: normalizedTime };

    const res = bot.vm.stepBar(normalizedBar);
    if (!res.ok) {
      const errMsg = res.error?.message ?? 'Algo bar execution error';
      bot.state.status = 'error';
      bot.state.lastError = errMsg;
      this.botLog(bot, 'error', `Algo "${bot.state.name}" error: ${errMsg}`);
      this.notify();
      return Promise.resolve();
    }

    bot.state.barsProcessed += 1;
    if (bot.state.status === 'error') {
      const enabled = this.isAlgoEnabled();
      bot.state.algoTradingEnabled = enabled;
      bot.state.status = enabled ? 'running' : 'paused_algo_off';
      bot.state.lastError = null;
    }

    if (normalizedBar.isBarClosed !== false) {
      bot.formingBar = null;
      bot.lastClosedBar = normalizedBar;
      bot.lastClosedBarTime = normalizedTime;
    } else {
      bot.formingBar = normalizedBar;
    }

    this.captureOutputsAndAlerts(bot, true);
    const intents = bot.vm.drainOrderIntents();
    bot.lastTickNotifyAt = Date.now();
    if (intents.length === 0) {
      this.notify();
      return Promise.resolve();
    }
    return this.dispatchOrderIntents(bot, intents);
  }

  feedTick(contextIdOrKey: string, tick: TickInput, symbol?: string): Promise<void> {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    if (!bot) return Promise.resolve();

    bot.vm.setAccountState(this.getAccountState(bot.state.symbol));
    const tickTimeSec = toEpochSeconds(tick.time);
    const tfSec = timeframeToSeconds(bot.state.timeframe);
    const bucketTime = Math.floor(tickTimeSec / tfSec) * tfSec;

    if (bot.lastClosedBarTime !== null && bucketTime < bot.lastClosedBarTime) {
      return Promise.resolve();
    }

    const mid = Number.isFinite(tick.bid) && Number.isFinite(tick.ask)
      ? (tick.bid + tick.ask) / 2
      : Number(tick.bid || tick.ask || 0);
    const collectedIntents: OrderIntentOutput[] = [];
    let rolledOver = false;
    let hadNewAlerts = false;

    if (bot.formingBar && bucketTime > bot.formingBar.time) {
      const closedBar: BarInput = {
        ...bot.formingBar,
        isBarClosed: true,
        isRealtime: true,
      };
      const closeRes = bot.vm.stepBar(closedBar);
      if (!closeRes.ok) {
        const errMsg = closeRes.error?.message ?? 'Algo bar rollover error';
        bot.state.status = 'error';
        bot.state.lastError = errMsg;
        this.botLog(bot, 'error', `Algo "${bot.state.name}" rollover error: ${errMsg}`);
        this.notify();
        return Promise.resolve();
      }
      rolledOver = true;
      bot.state.barsProcessed += 1;
      bot.lastClosedBar = closedBar;
      bot.lastClosedBarTime = closedBar.time;
      bot.formingBar = null;
      if (this.captureOutputsAndAlerts(bot, true)) {
        hadNewAlerts = true;
      }
      collectedIntents.push(...bot.vm.drainOrderIntents());
    }

    if (!bot.formingBar) {
      if (bot.lastClosedBarTime === bucketTime && bot.lastClosedBar) {
        bot.formingBar = {
          ...bot.lastClosedBar,
          barIndex: undefined,
          high: Math.max(bot.lastClosedBar.high, mid),
          low: Math.min(bot.lastClosedBar.low, mid),
          close: mid,
          volume: (bot.lastClosedBar.volume || 0) + (tick.volume ?? 0),
          bid: tick.bid,
          ask: tick.ask,
          isBarClosed: false,
          isRealtime: true,
        };
      } else {
        const seedBar: BarInput = {
          time: bucketTime,
          open: mid,
          high: mid,
          low: mid,
          close: mid,
          volume: 0,
          bid: tick.bid,
          ask: tick.ask,
          isBarClosed: false,
          isRealtime: true,
        };
        const seedRes = bot.vm.stepBar(seedBar);
        if (!seedRes.ok) {
          const errMsg = seedRes.error?.message ?? 'Algo bar seed error';
          bot.state.status = 'error';
          bot.state.lastError = errMsg;
          this.botLog(bot, 'error', `Algo "${bot.state.name}" seed error: ${errMsg}`);
          this.notify();
          return Promise.resolve();
        }
        bot.vm.drainOrderIntents();
        bot.formingBar = {
          ...seedBar,
          volume: tick.volume ?? 0,
        };
      }
    } else {
      bot.formingBar = {
        ...bot.formingBar,
        high: Math.max(bot.formingBar.high, mid),
        low: Math.min(bot.formingBar.low, mid),
        close: mid,
        volume: (bot.formingBar.volume || 0) + (tick.volume ?? 0),
        bid: tick.bid,
        ask: tick.ask,
      };
    }

    const tickRes = bot.vm.stepTick({
      time: tickTimeSec,
      bid: tick.bid,
      ask: tick.ask,
      volume: tick.volume,
    });
    if (!tickRes.ok) {
      const errMsg = tickRes.error?.message ?? 'Algo tick execution error';
      bot.state.status = 'error';
      bot.state.lastError = errMsg;
      this.botLog(bot, 'error', `Algo "${bot.state.name}" tick error: ${errMsg}`);
      this.notify();
      return Promise.resolve();
    }

    if (bot.state.status === 'error') {
      const enabled = this.isAlgoEnabled();
      bot.state.algoTradingEnabled = enabled;
      bot.state.status = enabled ? 'running' : 'paused_algo_off';
      bot.state.lastError = null;
    }

    if (this.captureOutputsAndAlerts(bot, true)) {
      hadNewAlerts = true;
    }
    collectedIntents.push(...bot.vm.drainOrderIntents());
    if (collectedIntents.length === 0) {
      const now = Date.now();
      if (rolledOver || hadNewAlerts || now - bot.lastTickNotifyAt >= TICK_NOTIFY_THROTTLE_MS) {
        bot.lastTickNotifyAt = now;
        this.notify();
      }
      return Promise.resolve();
    }
    bot.lastTickNotifyAt = Date.now();
    return this.dispatchOrderIntents(bot, collectedIntents);
  }

  private dispatchOrderIntents(bot: AttachedBotRecord, intents: OrderIntentOutput[]): Promise<void> {
    const algoEnabled = this.isAlgoEnabled();
    bot.state.algoTradingEnabled = algoEnabled;

    if (!algoEnabled) {
      bot.state.status = 'paused_algo_off';
      bot.state.ordersBlocked += intents.length;
      bot.state.lastOrderNote = `Blocked ${intents.length} order intent(s): Algo Trading is OFF`;
      const now = Date.now();
      if (now - bot.lastBlockedLogAt >= BLOCKED_LOG_THROTTLE_MS) {
        bot.lastBlockedLogAt = now;
        this.botLog(
          bot,
          'warning',
          `Algo "${bot.state.name}" (${bot.state.symbol}) blocked ${intents.length} order(s): Algo Trading is disabled`,
        );
      }
      this.notify();
      return Promise.resolve();
    }

    if (!bot.state.allowLiveTrading) {
      bot.state.ordersBlocked += intents.length;
      bot.state.lastOrderNote = 'Allow Algo Trading is disabled in strategy properties';
      const now = Date.now();
      if (now - bot.lastBlockedLogAt >= BLOCKED_LOG_THROTTLE_MS) {
        bot.lastBlockedLogAt = now;
        this.botLog(
          bot,
          'warning',
          `Algo "${bot.state.name}" (${bot.state.symbol}) blocked ${intents.length} order(s): Allow Algo Trading is disabled in strategy properties`,
        );
      }
      this.notify();
      return Promise.resolve();
    }

    if (bot.state.status !== 'error') {
      bot.state.status = 'running';
    }

    const tasks: Array<Promise<void>> = [];
    const now = Date.now();

    for (let i = 0; i < intents.length; i++) {
      const intent = intents[i];
      const signalKey = Number.isFinite(intent.barTime) && intent.barTime > 0
        ? `${intent.action}:t:${intent.barTime}`
        : `${intent.action}:${intent.barIndex}`;

      if (ENTRY_ACTIONS.has(intent.action)) {
        if (bot.dispatchedBarSignals.has(signalKey)) {
          continue;
        }
      }

      while (bot.orderTimestamps.length > 0 && now - bot.orderTimestamps[0] > RATE_LIMIT_WINDOW_MS) {
        bot.orderTimestamps.shift();
      }
      if (bot.orderTimestamps.length >= MAX_ORDERS_PER_WINDOW) {
        bot.state.ordersBlocked += 1;
        bot.state.lastOrderNote = `Rate limit exceeded (max ${MAX_ORDERS_PER_WINDOW} orders per 60s)`;
        if (now - bot.lastBlockedLogAt >= BLOCKED_LOG_THROTTLE_MS) {
          bot.lastBlockedLogAt = now;
          this.botLog(
            bot,
            'warning',
            `Algo "${bot.state.name}" (${bot.state.symbol}) rate-limited: max ${MAX_ORDERS_PER_WINDOW} orders per 60s`,
          );
        }
        continue;
      }

      if (ENTRY_ACTIONS.has(intent.action)) {
        if (bot.dispatchedBarSignals.size > 200) {
          bot.dispatchedBarSignals.clear();
        }
        bot.dispatchedBarSignals.add(signalKey);
      }
      bot.orderTimestamps.push(now);

      const tracked = this.executeSingleIntent(bot, intent).finally(() => {
        bot.inFlightOrders.delete(tracked);
      });
      bot.inFlightOrders.add(tracked);
      tasks.push(tracked);
    }

    if (tasks.length === 0) {
      this.notify();
      return Promise.resolve();
    }

    return Promise.all(tasks).then(() => {
      this.notify();
    });
  }

  private async executeSingleIntent(bot: AttachedBotRecord, intent: OrderIntentOutput): Promise<void> {
    const symbol = (intent.symbol || bot.state.symbol).trim();
    const login = this.getAccountLogin();

    const binaryEnabled = this.deps.isBinaryTcpEnabled
      ? Boolean(this.deps.isBinaryTcpEnabled())
      : isBinaryTcpOrderEnabled();
    const shouldUseBinaryDesktopApi = (
      hasExplicitBinaryOverride: boolean,
      hasExplicitLegacyOverride: boolean,
    ): boolean => {
      if (hasExplicitBinaryOverride) return true;
      if (binaryEnabled && !this.deps.tradeSocket && !hasExplicitLegacyOverride) {
        return true;
      }
      return false;
    };

    const socket = this.deps.tradeSocket ?? getTradeWebSocketClient();
    const canUseSocket = (hasExplicitRestMock: boolean): boolean => (
      this.deps.tradeSocket !== undefined || !hasExplicitRestMock
    );

    const placeOrderFn = this.deps.placeOrder ?? tradingV2Api.placeOrder;
    const placePendingOrderFn = this.deps.placePendingOrder ?? tradingV2Api.placePendingOrder;
    const closePositionFn = this.deps.closePosition ?? tradingV2Api.closePosition;
    const modifyPositionFn = this.deps.modifyPosition ?? tradingV2Api.modifyPosition;
    const cancelPendingOrderFn = this.deps.cancelPendingOrder ?? tradingV2Api.cancelPendingOrder;

    const needsLiveAccountForMarket =
      (intent.action === 'buy' || intent.action === 'sell')
      && !this.deps.placeOrder
      && !this.deps.tradeSocket
      && !this.deps.binaryOrdersApi?.placeMarketOrder
      && login === null;
    const needsLiveAccountForPending =
      (intent.action === 'buy_limit' || intent.action === 'sell_limit' || intent.action === 'buy_stop' || intent.action === 'sell_stop')
      && !this.deps.placePendingOrder
      && !this.deps.tradeSocket
      && !this.deps.binaryOrdersApi?.placePendingOrder
      && login === null;

    if (needsLiveAccountForMarket || needsLiveAccountForPending) {
      const msg = 'No active trading account login; cannot submit live algo order';
      bot.state.ordersBlocked += 1;
      bot.state.lastError = msg;
      bot.state.lastOrderNote = msg;
      this.botLog(bot, 'error', `Algo "${bot.state.name}": ${msg}`);
      dispatchOrderFeedback(msg, 'error');
      return;
    }

    const effectiveLogin = login ?? 0;
    const magic = deriveLocalBotMagic(bot.state.scriptId, symbol);
    const botComment = normalizeBotOrderComment(intent.comment, bot.state.name);

    const submitClose = async (ticket: number | string, volume?: number): Promise<void> => {
      if (shouldUseBinaryDesktopApi(
        Boolean(this.deps.binaryPositionsApi?.closePosition),
        Boolean(this.deps.closePosition),
      )) {
        const clientOrderId = createTradeOrderUuid();
        const opts = {
          ...(volume !== undefined && volume > 0 ? { volume } : {}),
          ...(login !== null ? { account_login: login } : {}),
          client_order_id: clientOrderId,
        };
        if (this.deps.binaryPositionsApi?.closePosition) {
          await this.deps.binaryPositionsApi.closePosition(ticket, opts);
        } else {
          await positionsApi.closePosition(ticket, opts);
        }
        return;
      }
      if (canUseSocket(Boolean(this.deps.closePosition))) {
        const clientOrderId = createTradeOrderUuid();
        const opts = {
          ...(volume !== undefined && volume > 0 ? { volume } : {}),
          ...(login !== null ? { account_login: login } : {}),
          client_order_id: clientOrderId,
        };
        if (socket.isReadyForOrders() && typeof socket.closePosition === 'function') {
          try {
            await socket.closePosition(ticket, opts);
            return;
          } catch (err) {
            if (!isRetryableTradeSocketTransportError(err)) throw err;
          }
        }
        await closePositionFn(ticket, opts);
        return;
      }
      if (volume !== undefined && volume > 0) {
        await closePositionFn(ticket, {
          volume,
          ...(login !== null ? { account_login: login } : {}),
        });
      } else {
        await closePositionFn(ticket, login !== null ? { account_login: login } : undefined);
      }
    };

    const submitModify = async (ticket: number | string, changes: ModifyPositionRequest): Promise<void> => {
      if (shouldUseBinaryDesktopApi(
        Boolean(this.deps.binaryPositionsApi?.modifyPosition),
        Boolean(this.deps.modifyPosition),
      )) {
        if (this.deps.binaryPositionsApi?.modifyPosition) {
          await this.deps.binaryPositionsApi.modifyPosition(ticket, changes);
        } else {
          await positionsApi.modifyPosition(ticket, changes);
        }
        return;
      }
      if (canUseSocket(Boolean(this.deps.modifyPosition))) {
        const clientOrderId = createTradeOrderUuid();
        if (socket.isReadyForOrders() && typeof socket.modifyPosition === 'function') {
          try {
            await socket.modifyPosition(ticket, {
              ...changes,
              ...(login !== null ? { account_login: login } : {}),
              symbol,
              client_order_id: clientOrderId,
            });
            return;
          } catch (err) {
            if (!isRetryableTradeSocketTransportError(err)) throw err;
          }
        }
        await modifyPositionFn(ticket, changes);
        return;
      }
      await modifyPositionFn(ticket, changes);
    };

    const submitCancel = async (ticket: number | string): Promise<void> => {
      if (shouldUseBinaryDesktopApi(
        Boolean(this.deps.binaryOrdersApi?.cancelOrder),
        Boolean(this.deps.cancelPendingOrder),
      )) {
        if (this.deps.binaryOrdersApi?.cancelOrder) {
          await this.deps.binaryOrdersApi.cancelOrder(ticket);
        } else {
          await ordersApi.cancelOrder(ticket);
        }
        return;
      }
      if (canUseSocket(Boolean(this.deps.cancelPendingOrder))) {
        const clientOrderId = createTradeOrderUuid();
        if (socket.isReadyForOrders() && typeof socket.cancelPendingOrder === 'function') {
          try {
            await socket.cancelPendingOrder(ticket, {
              ...(login !== null ? { account_login: login } : {}),
              client_order_id: clientOrderId,
            });
            return;
          } catch (err) {
            if (!isRetryableTradeSocketTransportError(err)) throw err;
          }
        }
        await cancelPendingOrderFn(ticket);
        return;
      }
      await cancelPendingOrderFn(ticket);
    };

    try {
      switch (intent.action) {
        case 'buy':
        case 'sell': {
          const side: TradeSide = intent.action;
          const volume = intent.volume && intent.volume > 0 ? intent.volume : 0.01;
          const sl = intent.sl !== undefined && Number.isFinite(intent.sl) && intent.sl > 0 ? intent.sl : undefined;
          const tp = intent.tp !== undefined && Number.isFinite(intent.tp) && intent.tp > 0 ? intent.tp : undefined;
          const clientOrderId = createTradeOrderUuid();

          let fillResult: unknown;
          if (shouldUseBinaryDesktopApi(
            Boolean(this.deps.binaryOrdersApi?.placeMarketOrder),
            Boolean(this.deps.placeOrder),
          )) {
            const binaryMarketReq = {
              login: effectiveLogin,
              account_login: effectiveLogin,
              client_order_id: clientOrderId,
              symbol,
              side,
              volume,
              ...(sl !== undefined ? { price_sl: sl, sl } : {}),
              ...(tp !== undefined ? { price_tp: tp, tp } : {}),
              ...(botComment !== undefined ? { comment: botComment } : {}),
              magic,
            };
            fillResult = this.deps.binaryOrdersApi?.placeMarketOrder
              ? await this.deps.binaryOrdersApi.placeMarketOrder(binaryMarketReq)
              : await ordersApi.placeMarketOrder(binaryMarketReq);
          } else {
            const restReq: PlaceOrderRequest = {
              login: effectiveLogin,
              ...(login !== null ? { account_login: login } : {}),
              client_order_id: clientOrderId,
              symbol,
              side,
              volume,
              ...(sl !== undefined ? { price_sl: sl, sl } : {}),
              ...(tp !== undefined ? { price_tp: tp, tp } : {}),
              ...(botComment !== undefined ? { comment: botComment } : {}),
              magic,
            };

            if (canUseSocket(Boolean(this.deps.placeOrder)) && socket.isReadyForOrders()) {
              try {
                fillResult = await socket.placeOrder(
                  {
                    account_login: effectiveLogin,
                    symbol,
                    side,
                    type: 'market',
                    volume,
                    ...(sl !== undefined ? { sl, price_sl: sl } : {}),
                    ...(tp !== undefined ? { tp, price_tp: tp } : {}),
                    ...(botComment !== undefined ? { comment: botComment } : {}),
                    magic,
                  },
                  clientOrderId,
                );
              } catch (err) {
                if (!isRetryableTradeSocketTransportError(err)) throw err;
                fillResult = await placeOrderFn(restReq);
              }
            } else {
              fillResult = await placeOrderFn(restReq);
            }
          }

          const { ticket, price } = extractFillSummary(fillResult);
          const ticketPart = ticket !== undefined ? ` #${ticket}` : '';
          const pricePart = price !== undefined ? ` @ ${price}` : '';
          bot.state.ordersSubmitted += 1;
          bot.state.lastError = null;
          bot.state.lastRejectionReason = null;
          bot.state.lastOrderNote = ticket !== undefined || price !== undefined
            ? `FILLED ${side.toUpperCase()} ${volume} ${symbol}${ticketPart}${pricePart}`
            : `${side.toUpperCase()} ${volume} ${symbol}`;
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'buy_limit':
        case 'sell_limit':
        case 'buy_stop':
        case 'sell_stop': {
          const orderType: PendingOrderType = intent.action;
          const side: TradeSide = intent.action.startsWith('buy') ? 'buy' : 'sell';
          const volume = intent.volume && intent.volume > 0 ? intent.volume : 0.01;
          if (intent.price === undefined || !Number.isFinite(intent.price) || intent.price <= 0) {
            throw new Error(`Missing valid price for ${intent.action}`);
          }
          const sl = intent.sl !== undefined && Number.isFinite(intent.sl) && intent.sl > 0 ? intent.sl : undefined;
          const tp = intent.tp !== undefined && Number.isFinite(intent.tp) && intent.tp > 0 ? intent.tp : undefined;
          const clientOrderId = createTradeOrderUuid();

          let pendingResult: unknown;
          if (shouldUseBinaryDesktopApi(
            Boolean(this.deps.binaryOrdersApi?.placePendingOrder),
            Boolean(this.deps.placePendingOrder),
          )) {
            const binaryPendingReq = {
              login: effectiveLogin,
              account_login: effectiveLogin,
              client_order_id: clientOrderId,
              symbol,
              side,
              type: orderType,
              volume,
              price: intent.price,
              ...(sl !== undefined ? { price_sl: sl, sl } : {}),
              ...(tp !== undefined ? { price_tp: tp, tp } : {}),
              ...(botComment !== undefined ? { comment: botComment } : {}),
              magic,
            };
            pendingResult = this.deps.binaryOrdersApi?.placePendingOrder
              ? await this.deps.binaryOrdersApi.placePendingOrder(binaryPendingReq)
              : await ordersApi.placePendingOrder(binaryPendingReq);
          } else {
            const restReq: PlacePendingOrderRequest = {
              login: effectiveLogin,
              ...(login !== null ? { account_login: login } : {}),
              client_order_id: clientOrderId,
              symbol,
              side,
              type: orderType,
              volume,
              price: intent.price,
              ...(sl !== undefined ? { price_sl: sl, sl } : {}),
              ...(tp !== undefined ? { price_tp: tp, tp } : {}),
              ...(botComment !== undefined ? { comment: botComment } : {}),
              magic,
            };

            if (
              canUseSocket(Boolean(this.deps.placePendingOrder))
              && socket.isReadyForOrders()
              && typeof socket.placePendingOrder === 'function'
            ) {
              try {
                pendingResult = await socket.placePendingOrder(
                  {
                    account_login: effectiveLogin,
                    login: effectiveLogin,
                    symbol,
                    side,
                    type: orderType,
                    volume,
                    price: intent.price,
                    ...(sl !== undefined ? { sl, price_sl: sl } : {}),
                    ...(tp !== undefined ? { tp, price_tp: tp } : {}),
                    ...(botComment !== undefined ? { comment: botComment } : {}),
                    magic,
                    client_order_id: clientOrderId,
                  },
                  clientOrderId,
                );
              } catch (err) {
                if (!isRetryableTradeSocketTransportError(err)) throw err;
                pendingResult = await placePendingOrderFn(restReq);
              }
            } else {
              pendingResult = await placePendingOrderFn(restReq);
            }
          }

          const { ticket } = extractFillSummary(pendingResult);
          const ticketPart = ticket !== undefined ? ` #${ticket}` : '';
          bot.state.ordersSubmitted += 1;
          bot.state.lastError = null;
          bot.state.lastRejectionReason = null;
          bot.state.lastOrderNote = `${orderType.toUpperCase()} ${volume} ${symbol} @ ${intent.price}${ticketPart}`;
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'close': {
          if (intent.ticket !== undefined && Number.isFinite(intent.ticket)) {
            await submitClose(intent.ticket, intent.volume && intent.volume > 0 ? intent.volume : undefined);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CLOSE #${intent.ticket} (${symbol})`;
          } else {
            const openPositions = this.getOpenPositionsForSymbol(symbol);
            if (openPositions.length === 0) {
              bot.state.lastOrderNote = `CLOSE skipped: no open position for ${symbol}`;
              return;
            }
            if (intent.volume && intent.volume > 0) {
              const first = openPositions[0];
              const vol = first.volume > 0 ? Math.min(intent.volume, first.volume) : intent.volume;
              await submitClose(first.ticket, vol);
              bot.state.ordersSubmitted += 1;
            } else {
              for (const pos of openPositions) {
                await submitClose(pos.ticket);
                bot.state.ordersSubmitted += 1;
              }
            }
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CLOSE ${symbol}`;
          }
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'close_all': {
          const openPositions = this.getOpenPositionsForSymbol(symbol);
          if (openPositions.length === 0) {
            bot.state.lastOrderNote = `CLOSE_ALL skipped: no open positions for ${symbol}`;
            return;
          }
          for (const pos of openPositions) {
            await submitClose(pos.ticket);
            bot.state.ordersSubmitted += 1;
          }
          bot.state.lastError = null;
          bot.state.lastRejectionReason = null;
          bot.state.lastOrderNote = `CLOSE_ALL ${openPositions.length} position(s) (${symbol})`;
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'modify': {
          const changes: ModifyPositionRequest = {
            ...(intent.sl !== undefined && Number.isFinite(intent.sl) ? { price_sl: intent.sl } : {}),
            ...(intent.tp !== undefined && Number.isFinite(intent.tp) ? { price_tp: intent.tp } : {}),
            ...(intent.comment ? { comment: intent.comment } : {}),
          };
          if (intent.ticket !== undefined && Number.isFinite(intent.ticket)) {
            await submitModify(intent.ticket, changes);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `MODIFY #${intent.ticket} (${symbol})`;
          } else {
            const openPositions = this.getOpenPositionsForSymbol(symbol);
            if (openPositions.length === 0) {
              bot.state.lastOrderNote = `MODIFY skipped: no open positions for ${symbol}`;
              return;
            }
            for (const pos of openPositions) {
              await submitModify(pos.ticket, changes);
              bot.state.ordersSubmitted += 1;
            }
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `MODIFY ${openPositions.length} position(s) (${symbol})`;
          }
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'cancel': {
          if (intent.ticket !== undefined && Number.isFinite(intent.ticket)) {
            await submitCancel(intent.ticket);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CANCEL #${intent.ticket} (${symbol})`;
          } else {
            const pending = this.getPendingOrdersForSymbol(symbol);
            if (pending.length === 0) {
              bot.state.lastOrderNote = `CANCEL skipped: no pending order for ${symbol}`;
              return;
            }
            await submitCancel(pending[0].ticket);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CANCEL #${pending[0].ticket} (${symbol})`;
          }
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'cancel_all': {
          const pending = this.getPendingOrdersForSymbol(symbol);
          if (pending.length === 0) {
            bot.state.lastOrderNote = `CANCEL_ALL skipped: no pending orders for ${symbol}`;
            return;
          }
          for (const ord of pending) {
            await submitCancel(ord.ticket);
            bot.state.ordersSubmitted += 1;
          }
          bot.state.lastError = null;
          bot.state.lastRejectionReason = null;
          bot.state.lastOrderNote = `CANCEL_ALL ${pending.length} order(s) (${symbol})`;
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      bot.state.ordersRejected += 1;
      bot.state.lastError = msg;
      bot.state.lastRejectionReason = msg;
      bot.state.lastOrderNote = `REJECTED (${intent.action.toUpperCase()}): ${msg}`;
      this.botLog(bot, 'error', `Algo "${bot.state.name}" (${symbol}): ${bot.state.lastOrderNote}`);
      dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'error');
    }
  }
}

export const localAlgoRunner = new LocalAlgoRunnerManager();
