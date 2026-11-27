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
import {
  readRegisteredSymbolContractSpec,
  readRegisteredSymbolPriceSpec,
  readRegisteredSymbolStopsLevel,
} from '../../services/dailyChangePriceModeRegistry';
import { getChartIndicatorBridge, type OHLCData } from '../../services/indicatorManager';
import { resolveTickFromLookup, useAppStore, type Order } from '../../store/useAppStore';
import { isAutomationAllowed, useSettingsStore } from '../../store/useSettingsStore';
import { useSystemJournalStore } from '../../store/useSystemJournalStore';
import type {
  ModifyPendingOrderRequest,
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
  PendingOrderSnapshot,
  PendingOrderType as VmPendingOrderType,
  PositionSnapshot,
  RuntimeOutputs,
  Rx5Manifest,
  Rx5ManifestInput,
  SymbolInfoInput,
  TickInput,
  TradeEventInput,
} from './orrnnTypes';
import { OrrnnAlgoVm } from './orrnnVmCore';

export interface LocalBotLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface LocalOrderExecutionResult {
  intentId?: string;
  action: OrderIntentAction;
  symbol: string;
  clientOrderId?: string;
  ticket?: number | string;
  dealTicket?: number | string;
  price?: number;
  filledVolume?: number;
  remainingVolume?: number;
  status: 'filled' | 'placed' | 'modified' | 'cancelled' | 'closed' | 'rejected' | 'skipped';
  rejectCode?: string;
  rejectReason?: string;
  latencyMs: number;
  timestamp: number;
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
  lastExecutionResult?: LocalOrderExecutionResult | null;
  snapshotVersion?: number;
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
  modifyPendingOrder?: TradeWebSocketClient['modifyPendingOrder'];
  cancelPendingOrder?: TradeWebSocketClient['cancelPendingOrder'];
}

export interface LocalAlgoBinaryOrdersAdapter {
  placeMarketOrder?: typeof ordersApi.placeMarketOrder;
  placePendingOrder?: typeof ordersApi.placePendingOrder;
  modifyPendingOrder?: typeof ordersApi.modifyPendingOrder;
  cancelOrder?: typeof ordersApi.cancelOrder;
}

export interface LocalAlgoBinaryPositionsAdapter {
  closePosition?: typeof positionsApi.closePosition;
  modifyPosition?: typeof positionsApi.modifyPosition;
  closeBy?: typeof positionsApi.closeBy;
}

export interface LocalOpenPositionRef {
  ticket: number | string;
  volume: number;
  symbol: string;
  side?: string;
  magic?: number;
  comment?: string;
  openTime?: number;
}

export interface LocalPendingOrderRef {
  ticket: number | string;
  symbol: string;
  type?: string;
  volume?: number;
  price?: number;
  stopLimitPrice?: number;
  sl?: number;
  tp?: number;
  magic?: number;
  comment?: string;
  setupTime?: number;
  expiration?: number;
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
  modifyPendingOrder?: typeof tradingV2Api.modifyPendingOrder;
  closePosition?: typeof tradingV2Api.closePosition;
  closeBy?: typeof tradingV2Api.closeBy;
  modifyPosition?: typeof tradingV2Api.modifyPosition;
  cancelPendingOrder?: typeof tradingV2Api.cancelPendingOrder;
  getAccountLogin?: () => number | null;
  getAccountState?: (symbol: string) => AccountStateInput;
  getSymbolInfo?: (symbol: string) => SymbolInfoInput | null;
  getOpenPositionsForSymbol?: (symbol: string) => LocalOpenPositionRef[];
  getPendingOrdersForSymbol?: (symbol: string) => LocalPendingOrderRef[];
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
  lastTimerTimeSec: number;
  snapshotVersion: number;
  lastSnapshotTimeMs: number;
  lastExecutionResult: LocalOrderExecutionResult | null;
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
  'buy_stop_limit',
  'sell_stop_limit',
]);

function preserveTicketRef(rawTicket: unknown): number | string | undefined {
  if (typeof rawTicket === 'number') {
    return Number.isFinite(rawTicket) && rawTicket > 0 ? rawTicket : undefined;
  }
  if (typeof rawTicket === 'string') {
    const trimmed = rawTicket.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    if (Number.isSafeInteger(n) && n > 0 && String(n) === trimmed) {
      return n;
    }
    return trimmed;
  }
  return undefined;
}

function extractTicketRef(intent: OrderIntentOutput): number | string | undefined {
  if (intent.ticketId && intent.ticketId.trim().length > 0) {
    return preserveTicketRef(intent.ticketId);
  }
  if (intent.ticket !== undefined && Number.isFinite(intent.ticket)) {
    return intent.ticket;
  }
  return undefined;
}

function extractCounterTicketRef(intent: OrderIntentOutput): number | string | undefined {
  if (intent.counterTicketId && intent.counterTicketId.trim().length > 0) {
    return preserveTicketRef(intent.counterTicketId);
  }
  const legacy = (intent as { counterTicket?: number | string }).counterTicket;
  return legacy !== undefined ? preserveTicketRef(legacy) : undefined;
}

function mapLocalExecStatusToVmStatus(
  status: LocalOrderExecutionResult['status'],
): 'filled' | 'accepted' | 'rejected' | 'canceled' | 'unknown' {
  switch (status) {
    case 'filled':
    case 'modified':
    case 'closed':
      return 'filled';
    case 'placed':
      return 'accepted';
    case 'cancelled':
      return 'canceled';
    case 'rejected':
      return 'rejected';
    default:
      return 'unknown';
  }
}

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

function isPermanentBrokerRejectionError(err: unknown): boolean {
  if (err instanceof TradeSocketOrderRejectedError) return true;
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { status?: unknown; statusCode?: unknown; code?: unknown };
  const status = typeof candidate.status === 'number'
    ? candidate.status
    : typeof candidate.statusCode === 'number'
      ? candidate.statusCode
      : undefined;
  return status !== undefined && status >= 400 && status < 500;
}

function extractRejectCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const candidate = err as { code?: unknown; status?: unknown };
  if (typeof candidate.code === 'string' && candidate.code.trim()) return candidate.code.trim();
  if (typeof candidate.status === 'number') return `HTTP_${candidate.status}`;
  return undefined;
}

function extractFillSummary(result: unknown): {
  ticket?: number | string;
  dealTicket?: number | string;
  price?: number;
  filledVolume?: number;
  remainingVolume?: number;
} {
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
  const rawDealTicket = nested.deal_ticket ?? root.deal_ticket;
  const dealTicket = (typeof rawDealTicket === 'number' && Number.isFinite(rawDealTicket) && rawDealTicket > 0)
    || (typeof rawDealTicket === 'string' && rawDealTicket.trim().length > 0)
    ? rawDealTicket
    : undefined;
  const rawPrice = nested.price ?? nested.price_open ?? nested.open_price ?? nested.fill_price
    ?? root.price ?? root.price_open ?? root.open_price ?? root.fill_price;
  const numPrice = typeof rawPrice === 'number' ? rawPrice : Number(rawPrice);
  const price = Number.isFinite(numPrice) && numPrice > 0 ? numPrice : undefined;
  const rawFilled = nested.filled_volume ?? nested.volume ?? root.filled_volume;
  const numFilled = typeof rawFilled === 'number' ? rawFilled : Number(rawFilled);
  const filledVolume = Number.isFinite(numFilled) && numFilled > 0 ? numFilled : undefined;
  const rawRemaining = nested.remaining_volume ?? root.remaining_volume;
  const numRemaining = typeof rawRemaining === 'number' ? rawRemaining : Number(rawRemaining);
  const remainingVolume = Number.isFinite(numRemaining) && numRemaining >= 0 ? numRemaining : undefined;
  return { ticket, dealTicket, price, filledVolume, remainingVolume };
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
    ...(state.lastExecutionResult ? { lastExecutionResult: { ...state.lastExecutionResult } } : {}),
    logs: state.logs.slice(),
  };
}

function toEpochSeconds(rawTime: unknown): number {
  if (typeof rawTime === 'string') {
    const trimmed = rawTime.trim();
    if (trimmed.length > 0) {
      const asNum = Number(trimmed);
      if (Number.isFinite(asNum)) {
        return asNum > 1e11 ? Math.floor(asNum / 1000) : Math.floor(asNum);
      }
      const parsedMs = Date.parse(trimmed);
      if (Number.isFinite(parsedMs)) {
        return Math.floor(parsedMs / 1000);
      }
    }
    return Math.floor(Date.now() / 1000);
  }
  const n = Number(rawTime);
  if (!Number.isFinite(n)) return Math.floor(Date.now() / 1000);
  return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
}

function parsePositiveTicketNumber(rawTicket: unknown): number | undefined {
  if (typeof rawTicket === 'number') {
    return Number.isFinite(rawTicket) && rawTicket > 0 ? rawTicket : undefined;
  }
  if (typeof rawTicket === 'string') {
    const trimmed = rawTicket.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function normalizeVmPendingOrderType(rawType: unknown, rawSide?: unknown): VmPendingOrderType | null {
  const typeNorm = String(rawType ?? '').trim().toLowerCase();
  const sideNorm = String(rawSide ?? '').trim().toLowerCase();
  switch (typeNorm) {
    case 'buy_limit':
    case 'sell_limit':
    case 'buy_stop':
    case 'sell_stop':
    case 'buy_stop_limit':
    case 'sell_stop_limit':
      return typeNorm;
    case 'limit':
      return sideNorm === 'sell' ? 'sell_limit' : sideNorm === 'buy' ? 'buy_limit' : null;
    case 'stop':
      return sideNorm === 'sell' ? 'sell_stop' : sideNorm === 'buy' ? 'buy_stop' : null;
    case 'stop_limit':
      return sideNorm === 'sell' ? 'sell_stop_limit' : sideNorm === 'buy' ? 'buy_stop_limit' : null;
    default:
      return null;
  }
}

function parseCurrenciesFromSymbol(symbol: string): { baseCurrency?: string; quoteCurrency?: string } {
  const clean = normalizeSymbolKey(symbol).replace(/[^A-Z0-9]/g, '');
  if (/^[A-Z]{6}$/.test(clean)) {
    return { baseCurrency: clean.slice(0, 3), quoteCurrency: clean.slice(3, 6) };
  }
  return {};
}

function inferDigitsFromPrice(price: unknown): number | undefined {
  const num = Number(price);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const text = String(num);
  const dotIdx = text.indexOf('.');
  if (dotIdx < 0) return 0;
  return Math.min(8, text.length - dotIdx - 1);
}

function defaultGetSymbolInfo(symbol: string): SymbolInfoInput {
  const norm = normalizeSymbolKey(symbol);
  const state = useAppStore.getState();
  const tick = resolveTickFromLookup(state.ticks, state.tickLookup, norm) ?? state.ticks[norm] ?? state.ticks[symbol];
  const priceSpec = readRegisteredSymbolPriceSpec(norm);
  const contractSpec = readRegisteredSymbolContractSpec(norm);
  const stopsLevel = readRegisteredSymbolStopsLevel(norm);
  const inferredDigits = priceSpec?.digits
    ?? (typeof tick?.digits === 'number' && Number.isFinite(tick.digits) ? tick.digits : undefined)
    ?? inferDigitsFromPrice(tick?.bid ?? tick?.ask);
  const digits = inferredDigits !== undefined ? Math.max(0, Math.min(8, Math.trunc(inferredDigits))) : undefined;
  const tickSize = priceSpec?.tickSize && priceSpec.tickSize > 0
    ? priceSpec.tickSize
    : digits !== undefined
      ? Math.pow(10, -digits)
      : undefined;
  const spread = tick && Number.isFinite(tick.ask) && Number.isFinite(tick.bid) && tick.ask >= tick.bid
    ? Number((tick.ask - tick.bid).toFixed(digits ?? 8))
    : undefined;
  const currencies = parseCurrenciesFromSymbol(norm);
  return {
    symbol: norm || symbol,
    ...(currencies.baseCurrency ? { baseCurrency: currencies.baseCurrency } : {}),
    ...(currencies.quoteCurrency ? { quoteCurrency: currencies.quoteCurrency } : {}),
    ...(tickSize !== undefined ? { tickSize, point: tickSize } : {}),
    ...(contractSpec?.contractSize ? { contractSize: contractSpec.contractSize } : {}),
    ...(digits !== undefined ? { digits } : {}),
    ...(stopsLevel !== undefined ? { stopsLevel } : {}),
    ...(spread !== undefined ? { spread } : {}),
  };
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

  const positionSnapshots: PositionSnapshot[] = [];
  for (let i = 0; i < appState.positions.length; i++) {
    const pos = appState.positions[i];
    const rawExt = pos as unknown as Record<string, unknown>;
    const ticket = preserveTicketRef(rawExt.ticket ?? pos.id) ?? 0;
    const volume = Math.abs(Number(pos.volume ?? pos.quantity ?? 0));
    if (!pos.symbol || !Number.isFinite(volume) || volume <= 0) continue;
    const side = String(pos.side || '').trim().toUpperCase() === 'SELL' ? 'sell' : 'buy';
    const openPrice = Number(pos.openPrice ?? pos.open_price ?? pos.price_open ?? 0);
    const currentPrice = Number(pos.currentPrice ?? pos.current_price ?? pos.price_current ?? openPrice);
    const sl = Number(pos.sl ?? pos.price_sl ?? 0);
    const tp = Number(pos.tp ?? pos.price_tp ?? 0);
    const profit = Number(pos.unrealizedPnL ?? pos.unrealized_pl ?? pos.profit ?? 0);
    const swap = Number(pos.swap ?? 0);
    const commission = Number(pos.commission ?? 0);
    const magicNum = Number(rawExt.magic ?? rawExt.magicNumber ?? 0);
    const openTimeSec = toEpochSeconds(pos.openTime ?? pos.time_create ?? pos.open_time ?? pos.time);
    positionSnapshots.push({
      ticket,
      symbol: normalizeSymbolKey(pos.symbol),
      side,
      volume,
      openPrice: Number.isFinite(openPrice) ? openPrice : 0,
      currentPrice: Number.isFinite(currentPrice) ? currentPrice : 0,
      sl: Number.isFinite(sl) ? sl : 0,
      tp: Number.isFinite(tp) ? tp : 0,
      profit: Number.isFinite(profit) ? profit : 0,
      swap: Number.isFinite(swap) ? swap : 0,
      commission: Number.isFinite(commission) ? commission : 0,
      magic: Number.isFinite(magicNum) ? magicNum : 0,
      comment: String(pos.comment ?? ''),
      openTime: openTimeSec,
    });
  }

  const orderStateExt = appState as unknown as { pendingOrders?: Order[]; orders?: Order[] };
  const rawOrders = orderStateExt.pendingOrders ?? orderStateExt.orders ?? [];
  const orderSnapshots: PendingOrderSnapshot[] = [];
  for (let i = 0; i < rawOrders.length; i++) {
    const ord = rawOrders[i];
    if (ord.status && ord.status !== 'PENDING' && ord.status !== 'TRIGGERED') continue;
    const rawExt = ord as unknown as Record<string, unknown>;
    const vmType = normalizeVmPendingOrderType(ord.type, ord.side);
    if (!vmType) continue;
    const ticket = preserveTicketRef(rawExt.ticket ?? ord.id) ?? 0;
    const volume = Number(ord.volume ?? 0);
    const price = Number(ord.price ?? 0);
    const triggerPrice = Number(rawExt.triggerPrice ?? rawExt.price_limit ?? rawExt.stop_limit_price ?? rawExt.stopLimitPrice ?? 0);
    const sl = Number(ord.sl ?? rawExt.price_sl ?? 0);
    const tp = Number(ord.tp ?? rawExt.price_tp ?? 0);
    const magicNum = Number(rawExt.magic ?? rawExt.magicNumber ?? 0);
    const expirationNum = Number(rawExt.expiration ?? rawExt.expiry ?? 0);
    const isStopLimit = vmType === 'buy_stop_limit' || vmType === 'sell_stop_limit';
    const orderEntryPrice = isStopLimit && Number.isFinite(triggerPrice) && triggerPrice > 0 ? triggerPrice : price;
    const stopLimitPrice = isStopLimit
      ? (Number.isFinite(triggerPrice) && triggerPrice > 0 ? price : undefined)
      : undefined;

    orderSnapshots.push({
      ticket,
      symbol: normalizeSymbolKey(ord.symbol),
      type: vmType,
      volume: Number.isFinite(volume) ? volume : 0,
      price: Number.isFinite(orderEntryPrice) ? orderEntryPrice : 0,
      ...(stopLimitPrice !== undefined && Number.isFinite(stopLimitPrice) && stopLimitPrice > 0
        ? { stopLimitPrice }
        : {}),
      sl: Number.isFinite(sl) ? sl : 0,
      tp: Number.isFinite(tp) ? tp : 0,
      magic: Number.isFinite(magicNum) ? magicNum : 0,
      comment: String(rawExt.comment ?? ''),
      setupTime: toEpochSeconds(rawExt.setupTime ?? rawExt.time_setup ?? ord.createdAt),
      expiration: Number.isFinite(expirationNum) && expirationNum > 0 ? toEpochSeconds(expirationNum) : 0,
    });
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
  const rawMarginLevel = Number(
    appState.account?.marginLevel
    ?? (appState.account as { margin_level?: number } | null)?.margin_level
    ?? (margin > 0 ? (equity / margin) * 100 : 0),
  );
  const marginLevel = Number.isFinite(rawMarginLevel) ? rawMarginLevel : 0;
  const rawLeverage = Number(appState.account?.leverage ?? 0);
  const leverage = Number.isFinite(rawLeverage) && rawLeverage > 0 ? rawLeverage : undefined;
  const currency = typeof appState.account?.currency === 'string' && appState.account.currency.trim()
    ? appState.account.currency.trim().toUpperCase()
    : undefined;
  const loginNum = defaultGetAccountLogin();
  const activeSaved = loginNum !== null
    ? appState.savedAccounts?.find((acc) => Number(acc.login) === loginNum)
    : undefined;
  const isDemo = activeSaved?.accountType
    ? activeSaved.accountType !== 'real'
    : activeSaved?.isLive !== undefined
      ? !activeSaved.isLive
      : true;

  return {
    balance,
    equity,
    freeMargin: Number.isFinite(freeMargin) ? freeMargin : 0,
    margin,
    positionSize,
    positionAvgPrice: totalAbsVol > 0 ? weightedPriceSum / totalAbsVol : 0,
    positionPnl,
    positionCount: matching.length,
    positions: positionSnapshots,
    orders: orderSnapshots,
    ...(currency ? { currency } : {}),
    ...(leverage !== undefined ? { leverage } : {}),
    marginLevel,
    accountMode: 'hedging',
    isDemo,
  };
}

function defaultGetOpenPositionsForSymbol(symbol: string): LocalOpenPositionRef[] {
  const target = normalizeSymbolKey(symbol);
  return useAppStore.getState().positions
    .filter((pos) => normalizeSymbolKey(pos.symbol) === target)
    .map((pos) => {
      const ext = pos as unknown as Record<string, unknown>;
      const magic = Number(ext.magic ?? ext.magicNumber ?? 0);
      return {
        ticket: pos.id,
        volume: Number(pos.volume ?? pos.quantity ?? 0),
        symbol: pos.symbol,
        side: pos.side,
        magic: Number.isFinite(magic) ? magic : 0,
        comment: typeof pos.comment === 'string' ? pos.comment : undefined,
        openTime: toEpochSeconds(pos.openTime ?? pos.time_create ?? pos.open_time ?? pos.time),
      };
    });
}

function defaultGetPendingOrdersForSymbol(symbol: string): LocalPendingOrderRef[] {
  const target = normalizeSymbolKey(symbol);
  const state = useAppStore.getState() as unknown as { pendingOrders?: Order[]; orders?: Order[] };
  const rows = state.pendingOrders ?? state.orders ?? [];
  return rows
    .filter((ord) => (
      normalizeSymbolKey(ord.symbol) === target
      && (!ord.status || ord.status === 'PENDING' || ord.status === 'TRIGGERED')
    ))
    .map((ord) => {
      const ext = ord as unknown as Record<string, unknown>;
      const magic = Number(ext.magic ?? ext.magicNumber ?? 0);
      const stopLimit = Number(ext.stopLimitPrice ?? ext.price_limit ?? ext.triggerPrice ?? 0);
      const expiration = Number(ext.expiration ?? ext.expiry ?? 0);
      return {
        ticket: (ext.ticket as number | string | undefined) ?? ord.id,
        symbol: ord.symbol,
        type: ord.type,
        volume: Number(ord.volume ?? 0),
        price: Number(ord.price ?? 0),
        ...(Number.isFinite(stopLimit) && stopLimit > 0 ? { stopLimitPrice: stopLimit } : {}),
        ...(ord.sl !== undefined ? { sl: ord.sl } : {}),
        ...(ord.tp !== undefined ? { tp: ord.tp } : {}),
        magic: Number.isFinite(magic) ? magic : 0,
        comment: typeof ext.comment === 'string' ? ext.comment : undefined,
        setupTime: toEpochSeconds(ext.setupTime ?? ord.createdAt),
        ...(Number.isFinite(expiration) && expiration > 0 ? { expiration: toEpochSeconds(expiration) } : {}),
      };
    });
}

function selectBotScopedPositions(
  positions: readonly LocalOpenPositionRef[],
  botMagic: number,
  intent: OrderIntentOutput,
): LocalOpenPositionRef[] {
  const scope = String((intent as { scope?: unknown }).scope ?? 'owned').trim().toLowerCase();
  if (scope === 'all') {
    return positions.slice();
  }
  const hasExplicitMagicMetadata = positions.some((p) => typeof p.magic === 'number');
  if (!hasExplicitMagicMetadata) {
    return positions.slice();
  }
  return positions.filter((p) => p.magic === botMagic);
}

function selectBotScopedOrders(
  orders: readonly LocalPendingOrderRef[],
  botMagic: number,
  intent: OrderIntentOutput,
): LocalPendingOrderRef[] {
  const scope = String((intent as { scope?: unknown }).scope ?? 'owned').trim().toLowerCase();
  if (scope === 'all') {
    return orders.slice();
  }
  const hasExplicitMagicMetadata = orders.some((o) => typeof o.magic === 'number');
  if (!hasExplicitMagicMetadata) {
    return orders.slice();
  }
  return orders.filter((o) => o.magic === botMagic);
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

  private getOpenPositionsForSymbol(symbol: string): LocalOpenPositionRef[] {
    return this.deps.getOpenPositionsForSymbol
      ? this.deps.getOpenPositionsForSymbol(symbol)
      : defaultGetOpenPositionsForSymbol(symbol);
  }

  private getPendingOrdersForSymbol(symbol: string): LocalPendingOrderRef[] {
    return this.deps.getPendingOrdersForSymbol
      ? this.deps.getPendingOrdersForSymbol(symbol)
      : defaultGetPendingOrdersForSymbol(symbol);
  }

  private resolveSymbolInfo(symbol: string): SymbolInfoInput {
    const base = defaultGetSymbolInfo(symbol);
    const custom = this.deps.getSymbolInfo ? this.deps.getSymbolInfo(symbol) : null;
    return custom ? { ...base, ...custom } : base;
  }

  private resolveHydratedAccountState(
    symbol: string,
    botMeta?: {
      botId: string;
      botMagic: number;
      snapshotVersion: number;
      snapshotTimeMs: number;
      allowLiveTrading: boolean;
    },
  ): AccountStateInput {
    const base = this.getAccountState(symbol);
    let positions = base.positions;
    if (positions === undefined && this.deps.getOpenPositionsForSymbol) {
      const refs = this.getOpenPositionsForSymbol(symbol);
      positions = refs.map((p) => ({
        ticket: preserveTicketRef(p.ticket) ?? 0,
        symbol: normalizeSymbolKey(p.symbol),
        side: String(p.side || '').trim().toLowerCase() === 'sell' ? 'sell' : 'buy',
        volume: Math.abs(Number(p.volume ?? 0)),
        openPrice: 0,
        currentPrice: 0,
        sl: 0,
        tp: 0,
        profit: 0,
        swap: 0,
        commission: 0,
        magic: typeof p.magic === 'number' && Number.isFinite(p.magic) ? p.magic : 0,
        comment: p.comment ?? '',
        openTime: p.openTime ?? 0,
      }));
    }
    let orders = base.orders;
    if (orders === undefined && this.deps.getPendingOrdersForSymbol) {
      const refs = this.getPendingOrdersForSymbol(symbol);
      orders = refs
        .map((o): PendingOrderSnapshot | null => {
          const vmType = normalizeVmPendingOrderType(o.type);
          if (!vmType) return null;
          return {
            ticket: preserveTicketRef(o.ticket) ?? 0,
            symbol: normalizeSymbolKey(o.symbol),
            type: vmType,
            volume: Number(o.volume ?? 0),
            price: Number(o.price ?? 0),
            ...(o.stopLimitPrice !== undefined ? { stopLimitPrice: o.stopLimitPrice } : {}),
            sl: Number(o.sl ?? 0),
            tp: Number(o.tp ?? 0),
            magic: typeof o.magic === 'number' && Number.isFinite(o.magic) ? o.magic : 0,
            comment: o.comment ?? '',
            setupTime: o.setupTime ?? 0,
            expiration: o.expiration ?? 0,
          };
        })
        .filter((o): o is PendingOrderSnapshot => o !== null);
    }
    const algoAllowed = base.algoAllowed ?? this.isAlgoEnabled();
    const tradeAllowed = base.tradeAllowed ?? (botMeta ? algoAllowed && botMeta.allowLiveTrading : algoAllowed);
    return {
      ...base,
      ...(positions !== undefined ? { positions } : {}),
      ...(orders !== undefined ? { orders } : {}),
      accountMode: base.accountMode ?? 'hedging',
      isDemo: base.isDemo ?? true,
      ...(botMeta
        ? {
            botId: base.botId ?? botMeta.botId,
            botMagic: base.botMagic ?? botMeta.botMagic,
            snapshotVersion: base.snapshotVersion ?? botMeta.snapshotVersion,
            snapshotTimeMs: base.snapshotTimeMs ?? botMeta.snapshotTimeMs,
          }
        : {}),
      tradeAllowed,
      algoAllowed,
    };
  }

  private syncBotVmContext(bot: AttachedBotRecord, bumpVersion = false): void {
    if (bumpVersion) {
      bot.snapshotVersion += 1;
      bot.lastSnapshotTimeMs = Date.now();
      bot.state.snapshotVersion = bot.snapshotVersion;
    }
    const botMagic = deriveLocalBotMagic(bot.state.scriptId, bot.state.symbol);
    bot.vm.setBotIdentity({ botId: bot.botKey, botMagic });
    bot.vm.setSymbolInfo(this.resolveSymbolInfo(bot.state.symbol));
    bot.vm.setTimeframe(bot.state.timeframe);
    bot.vm.setAccountState(this.resolveHydratedAccountState(bot.state.symbol, {
      botId: bot.botKey,
      botMagic,
      snapshotVersion: bot.snapshotVersion,
      snapshotTimeMs: bot.lastSnapshotTimeMs,
      allowLiveTrading: bot.state.allowLiveTrading,
    }));
  }

  private runVmDeinit(bot: AttachedBotRecord): void {
    try {
      const res = bot.vm.stepDeinit();
      if (!res.ok) {
        this.botLog(bot, 'warning', `Algo "${bot.state.name}" deinit error: ${res.error?.message ?? 'unknown'}`);
      }
      this.captureOutputsAndAlerts(bot, true);
      bot.vm.drainOrderIntents();
    } catch {
      // Best-effort deinit lifecycle hook on detach
    }
  }

  private async recordExecutionResult(
    bot: AttachedBotRecord,
    result: LocalOrderExecutionResult,
    tradeEvent?: TradeEventInput,
    hookDepth = 0,
  ): Promise<void> {
    bot.lastExecutionResult = result;
    bot.state.lastExecutionResult = { ...result };
    if (result.intentId) {
      bot.vm.recordExecutionResult({
        intentId: result.intentId,
        status: mapLocalExecStatusToVmStatus(result.status),
        ...(result.ticket !== undefined ? { ticket: String(result.ticket) } : {}),
        ...(result.dealTicket !== undefined ? { dealTicket: String(result.dealTicket) } : {}),
        ...(result.filledVolume !== undefined ? { filledVolume: result.filledVolume } : {}),
        ...(result.remainingVolume !== undefined ? { remainingVolume: result.remainingVolume } : {}),
        ...(result.price !== undefined ? { price: result.price } : {}),
        ...(result.rejectCode ? { rejectCode: result.rejectCode } : {}),
        ...(result.rejectReason ? { rejectReason: result.rejectReason } : {}),
        ...(result.latencyMs !== undefined ? { latencyMs: result.latencyMs } : {}),
        updatedTimeMs: result.timestamp,
      });
    }
    if (!tradeEvent) return;

    this.syncBotVmContext(bot, true);
    try {
      const stepRes = bot.vm.stepTrade(
        result.intentId && !tradeEvent.intentId
          ? { ...tradeEvent, intentId: result.intentId }
          : tradeEvent,
      );
      if (!stepRes.ok) {
        this.botLog(bot, 'warning', `Algo "${bot.state.name}" on_trade error: ${stepRes.error?.message ?? 'unknown'}`);
        return;
      }
      this.captureOutputsAndAlerts(bot, true);
      const hookIntents = bot.vm.drainOrderIntents();
      if (hookIntents.length > 0 && tradeEvent.type !== 'reject' && hookDepth < 1) {
        await this.dispatchOrderIntents(bot, hookIntents, hookDepth + 1);
      }
    } catch (err) {
      this.botLog(
        bot,
        'warning',
        `Algo "${bot.state.name}" on_trade dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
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
      const handle = await vm.loadRx5(record.rx5Bytes, undefined, { allowServerOnly: false });

      if (this.bots.get(record.botKey) !== record) {
        vm.dispose();
        return { ok: false, error: 'Bot not attached' };
      }

      const botMagic = deriveLocalBotMagic(record.state.scriptId, record.state.symbol);
      vm.setBotIdentity({ botId: record.botKey, botMagic });
      vm.setSymbolInfo(this.resolveSymbolInfo(record.state.symbol));
      vm.setTimeframe(record.state.timeframe);
      vm.setAccountState(this.resolveHydratedAccountState(record.state.symbol, {
        botId: record.botKey,
        botMagic,
        snapshotVersion: record.snapshotVersion,
        snapshotTimeMs: record.lastSnapshotTimeMs,
        allowLiveTrading: options?.allowLiveTrading ?? record.state.allowLiveTrading,
      }));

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

      const stateOrders = (state as unknown as { orders?: unknown; pendingOrders?: unknown });
      const prevOrders = (prevState as unknown as { orders?: unknown; pendingOrders?: unknown });
      if (
        state.account !== prevState.account
        || state.positions !== prevState.positions
        || stateOrders.orders !== prevOrders.orders
        || stateOrders.pendingOrders !== prevOrders.pendingOrders
      ) {
        for (const bot of this.bots.values()) {
          this.syncBotVmContext(bot, true);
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

      const decoded = await decodeAndVerifyRx5Async(rx5Copy, { rejectServerOnly: true });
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

      const handle = await vm.loadRx5(rx5Copy, undefined, { allowServerOnly: false });
      const botKey = buildLocalBotKey(input.contextId, symbol);
      const botMagic = deriveLocalBotMagic(input.scriptId, symbol);

      vm.setBotIdentity({ botId: botKey, botMagic });
      vm.setSymbolInfo(this.resolveSymbolInfo(symbol));
      vm.setTimeframe(timeframe);
      vm.setAccountState(this.resolveHydratedAccountState(symbol, {
        botId: botKey,
        botMagic,
        snapshotVersion: 1,
        snapshotTimeMs: Date.now(),
        allowLiveTrading,
      }));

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

      const previous = this.bots.get(botKey);
      if (previous) {
        this.runVmDeinit(previous);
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
        lastExecutionResult: null,
        snapshotVersion: 1,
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
        lastTimerTimeSec: lastClosedBarTime ?? -1,
        snapshotVersion: 1,
        lastSnapshotTimeMs: Date.now(),
        lastExecutionResult: null,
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
      this.runVmDeinit(bot);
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
      this.runVmDeinit(bot);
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
      this.runVmDeinit(bot);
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

  private runTimerStep(bot: AttachedBotRecord, nowSec: number, collectedIntents: OrderIntentOutput[]): boolean {
    if (nowSec <= bot.lastTimerTimeSec) return false;
    bot.lastTimerTimeSec = nowSec;
    const timerRes = bot.vm.stepTimer(nowSec);
    if (!timerRes.ok) {
      this.botLog(bot, 'warning', `Algo "${bot.state.name}" timer error: ${timerRes.error?.message ?? 'unknown'}`);
      return false;
    }
    const hadAlerts = this.captureOutputsAndAlerts(bot, true);
    collectedIntents.push(...bot.vm.drainOrderIntents());
    return hadAlerts;
  }

  async feedTimer(contextIdOrKey?: string, nowSec?: number, symbol?: string): Promise<void> {
    const targets = contextIdOrKey ? this.resolveBots(contextIdOrKey, symbol) : Array.from(this.bots.values());
    if (targets.length === 0) return;
    const timestampSec = nowSec !== undefined ? toEpochSeconds(nowSec) : Math.floor(Date.now() / 1000);
    for (const bot of targets) {
      this.syncBotVmContext(bot, false);
      const timerRes = bot.vm.stepTimer(timestampSec);
      if (!timerRes.ok) {
        const errMsg = timerRes.error?.message ?? 'Algo timer execution error';
        bot.state.status = 'error';
        bot.state.lastError = errMsg;
        this.botLog(bot, 'error', `Algo "${bot.state.name}" timer error: ${errMsg}`);
        this.notify();
        continue;
      }
      bot.lastTimerTimeSec = Math.max(bot.lastTimerTimeSec, timestampSec);
      this.captureOutputsAndAlerts(bot, true);
      const intents = bot.vm.drainOrderIntents();
      if (intents.length > 0) {
        await this.dispatchOrderIntents(bot, intents);
      } else {
        this.notify();
      }
    }
  }

  feedBar(contextIdOrKey: string, bar: BarInput, symbol?: string): Promise<void> {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    if (!bot) return Promise.resolve();

    this.syncBotVmContext(bot, false);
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

    const intents: OrderIntentOutput[] = [];
    if (normalizedBar.isBarClosed !== false) {
      bot.formingBar = null;
      bot.lastClosedBar = normalizedBar;
      bot.lastClosedBarTime = normalizedTime;
      this.captureOutputsAndAlerts(bot, true);
      intents.push(...bot.vm.drainOrderIntents());
      this.runTimerStep(bot, normalizedTime, intents);
    } else {
      bot.formingBar = normalizedBar;
      this.captureOutputsAndAlerts(bot, true);
      intents.push(...bot.vm.drainOrderIntents());
    }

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

    this.syncBotVmContext(bot, false);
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
      if (this.runTimerStep(bot, closedBar.time, collectedIntents)) {
        hadNewAlerts = true;
      }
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
        collectedIntents.push(...bot.vm.drainOrderIntents());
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
    if (this.runTimerStep(bot, tickTimeSec, collectedIntents)) {
      hadNewAlerts = true;
    }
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

  private dispatchOrderIntents(
    bot: AttachedBotRecord,
    intents: OrderIntentOutput[],
    hookDepth = 0,
  ): Promise<void> {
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
      const intentSeq = intent.intentId ? (intent.intentId.split(':').pop() ?? '') : '';
      const seqSuffix = intentSeq ? `:${intentSeq}` : '';
      const signalKey = Number.isFinite(intent.barTime) && intent.barTime > 0
        ? `${intent.action}:t:${intent.barTime}${seqSuffix}`
        : `${intent.action}:${intent.barIndex}${seqSuffix}`;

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

      const tracked = this.executeSingleIntent(bot, intent, hookDepth).finally(() => {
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

  private async executeSingleIntent(
    bot: AttachedBotRecord,
    intent: OrderIntentOutput,
    hookDepth = 0,
  ): Promise<void> {
    const startedAt = Date.now();
    const symbol = (intent.symbol || bot.state.symbol).trim();
    const intentId = intent.intentId;
    const ticketRef = extractTicketRef(intent);
    const counterRef = extractCounterTicketRef(intent);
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
    const modifyPendingOrderFn = this.deps.modifyPendingOrder ?? tradingV2Api.modifyPendingOrder;
    const closePositionFn = this.deps.closePosition ?? tradingV2Api.closePosition;
    const closeByFn = this.deps.closeBy ?? tradingV2Api.closeBy;
    const modifyPositionFn = this.deps.modifyPosition ?? tradingV2Api.modifyPosition;
    const cancelPendingOrderFn = this.deps.cancelPendingOrder ?? tradingV2Api.cancelPendingOrder;

    const needsLiveAccountForMarket =
      (intent.action === 'buy' || intent.action === 'sell')
      && !this.deps.placeOrder
      && !this.deps.tradeSocket
      && !this.deps.binaryOrdersApi?.placeMarketOrder
      && login === null;
    const needsLiveAccountForPending =
      (
        intent.action === 'buy_limit'
        || intent.action === 'sell_limit'
        || intent.action === 'buy_stop'
        || intent.action === 'sell_stop'
        || intent.action === 'buy_stop_limit'
        || intent.action === 'sell_stop_limit'
      )
      && !this.deps.placePendingOrder
      && !this.deps.tradeSocket
      && !this.deps.binaryOrdersApi?.placePendingOrder
      && login === null;

    if (needsLiveAccountForMarket || needsLiveAccountForPending) {
      const msg = 'No active trading account login; cannot submit live algo order';
      bot.state.ordersBlocked += 1;
      bot.state.lastError = msg;
      bot.state.lastOrderNote = msg;
      await this.recordExecutionResult(bot, {
        ...(intentId ? { intentId } : {}),
        action: intent.action,
        symbol,
        status: 'rejected',
        rejectCode: 'NO_ACTIVE_ACCOUNT',
        rejectReason: msg,
        latencyMs: Date.now() - startedAt,
        timestamp: Date.now(),
      });
      this.botLog(bot, 'error', `Algo "${bot.state.name}": ${msg}`);
      dispatchOrderFeedback(msg, 'error');
      return;
    }

    const effectiveLogin = login ?? 0;
    const magic = deriveLocalBotMagic(bot.state.scriptId, symbol);
    const botComment = normalizeBotOrderComment(intent.comment, bot.state.name);

    const submitClose = async (ticket: number | string, volume?: number): Promise<unknown> => {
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
          return this.deps.binaryPositionsApi.closePosition(ticket, opts);
        }
        return positionsApi.closePosition(ticket, opts);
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
            return await socket.closePosition(ticket, opts);
          } catch (err) {
            if (!isRetryableTradeSocketTransportError(err) || isPermanentBrokerRejectionError(err)) throw err;
          }
        }
        return closePositionFn(ticket, opts);
      }
      if (volume !== undefined && volume > 0) {
        return closePositionFn(ticket, {
          volume,
          ...(login !== null ? { account_login: login } : {}),
        });
      }
      return closePositionFn(ticket, login !== null ? { account_login: login } : undefined);
    };

    const submitCloseBy = async (ticket: number | string, otherTicket: number | string): Promise<unknown> => {
      const clientOrderId = createTradeOrderUuid();
      if (shouldUseBinaryDesktopApi(
        Boolean(this.deps.binaryPositionsApi?.closeBy),
        Boolean(this.deps.closeBy),
      )) {
        const opts = {
          ...(login !== null ? { account_login: login } : {}),
          symbol,
          client_order_id: clientOrderId,
        };
        if (this.deps.binaryPositionsApi?.closeBy) {
          return this.deps.binaryPositionsApi.closeBy(ticket, otherTicket, opts);
        }
        return positionsApi.closeBy(ticket, otherTicket, opts);
      }
      const numTicket = parsePositiveTicketNumber(ticket);
      const numOther = parsePositiveTicketNumber(otherTicket);
      if (numTicket === undefined || numOther === undefined) {
        throw new Error('Invalid ticket pair for close_by');
      }
      return closeByFn({
        ticket: numTicket,
        other_ticket: numOther,
        ...(login !== null ? { account_login: login } : {}),
        client_order_id: clientOrderId,
      });
    };

    const submitModify = async (ticket: number | string, changes: ModifyPositionRequest): Promise<unknown> => {
      if (shouldUseBinaryDesktopApi(
        Boolean(this.deps.binaryPositionsApi?.modifyPosition),
        Boolean(this.deps.modifyPosition),
      )) {
        if (this.deps.binaryPositionsApi?.modifyPosition) {
          return this.deps.binaryPositionsApi.modifyPosition(ticket, changes);
        }
        return positionsApi.modifyPosition(ticket, changes);
      }
      if (canUseSocket(Boolean(this.deps.modifyPosition))) {
        const clientOrderId = createTradeOrderUuid();
        if (socket.isReadyForOrders() && typeof socket.modifyPosition === 'function') {
          try {
            return await socket.modifyPosition(ticket, {
              ...changes,
              ...(login !== null ? { account_login: login } : {}),
              symbol,
              client_order_id: clientOrderId,
            });
          } catch (err) {
            if (!isRetryableTradeSocketTransportError(err) || isPermanentBrokerRejectionError(err)) throw err;
          }
        }
        return modifyPositionFn(ticket, changes);
      }
      return modifyPositionFn(ticket, changes);
    };

    const submitModifyPending = async (
      ticket: number | string,
      changes: ModifyPendingOrderRequest,
    ): Promise<unknown> => {
      if (shouldUseBinaryDesktopApi(
        Boolean(this.deps.binaryOrdersApi?.modifyPendingOrder),
        Boolean(this.deps.modifyPendingOrder),
      )) {
        if (this.deps.binaryOrdersApi?.modifyPendingOrder) {
          return this.deps.binaryOrdersApi.modifyPendingOrder(ticket, changes);
        }
        return ordersApi.modifyPendingOrder(ticket, changes);
      }
      if (canUseSocket(Boolean(this.deps.modifyPendingOrder))) {
        const clientOrderId = createTradeOrderUuid();
        if (socket.isReadyForOrders() && typeof socket.modifyPendingOrder === 'function') {
          try {
            return await socket.modifyPendingOrder(ticket, {
              ...(changes.price !== undefined ? { price: changes.price } : {}),
              ...(changes.price_limit !== undefined ? { price_limit: changes.price_limit } : {}),
              ...(changes.price_sl !== undefined ? { price_sl: changes.price_sl } : {}),
              ...(changes.price_tp !== undefined ? { price_tp: changes.price_tp } : {}),
              ...(changes.expiration !== undefined ? { expiration: changes.expiration } : {}),
              ...(changes.comment !== undefined ? { comment: changes.comment } : {}),
              ...(login !== null ? { account_login: login } : {}),
              symbol,
              client_order_id: clientOrderId,
            });
          } catch (err) {
            if (!isRetryableTradeSocketTransportError(err) || isPermanentBrokerRejectionError(err)) throw err;
          }
        }
        return modifyPendingOrderFn(ticket, changes);
      }
      return modifyPendingOrderFn(ticket, changes);
    };

    const submitCancel = async (ticket: number | string): Promise<unknown> => {
      if (shouldUseBinaryDesktopApi(
        Boolean(this.deps.binaryOrdersApi?.cancelOrder),
        Boolean(this.deps.cancelPendingOrder),
      )) {
        if (this.deps.binaryOrdersApi?.cancelOrder) {
          return this.deps.binaryOrdersApi.cancelOrder(ticket);
        }
        return ordersApi.cancelOrder(ticket);
      }
      if (canUseSocket(Boolean(this.deps.cancelPendingOrder))) {
        const clientOrderId = createTradeOrderUuid();
        if (socket.isReadyForOrders() && typeof socket.cancelPendingOrder === 'function') {
          try {
            return await socket.cancelPendingOrder(ticket, {
              ...(login !== null ? { account_login: login } : {}),
              client_order_id: clientOrderId,
            });
          } catch (err) {
            if (!isRetryableTradeSocketTransportError(err) || isPermanentBrokerRejectionError(err)) throw err;
          }
        }
        return cancelPendingOrderFn(ticket);
      }
      return cancelPendingOrderFn(ticket);
    };

    try {
      switch (intent.action) {
        case 'buy':
        case 'sell': {
          if (intent.volume === undefined || !Number.isFinite(intent.volume) || intent.volume <= 0) {
            throw new Error(`Invalid order volume (${String(intent.volume)}) for ${intent.action}`);
          }
          const side: TradeSide = intent.action;
          const volume = intent.volume;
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
                if (!isRetryableTradeSocketTransportError(err) || isPermanentBrokerRejectionError(err)) throw err;
                fillResult = await placeOrderFn(restReq);
              }
            } else {
              fillResult = await placeOrderFn(restReq);
            }
          }

          const { ticket, dealTicket, price, filledVolume, remainingVolume } = extractFillSummary(fillResult);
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
          await this.recordExecutionResult(
            bot,
            {
              ...(intentId ? { intentId } : {}),
              action: intent.action,
              symbol,
              clientOrderId,
              ...(ticket !== undefined ? { ticket } : {}),
              ...(dealTicket !== undefined ? { dealTicket } : {}),
              ...(price !== undefined ? { price } : {}),
              filledVolume: filledVolume ?? volume,
              ...(remainingVolume !== undefined ? { remainingVolume } : {}),
              status: 'filled',
              latencyMs: Date.now() - startedAt,
              timestamp: Date.now(),
            },
            {
              type: 'fill',
              ...(intentId ? { intentId } : {}),
              ticket: preserveTicketRef(ticket),
              ...(dealTicket !== undefined ? { dealTicket: preserveTicketRef(dealTicket) } : {}),
              symbol,
              volume: filledVolume ?? volume,
              price,
              comment: botComment,
            },
            hookDepth,
          );
          break;
        }

        case 'buy_limit':
        case 'sell_limit':
        case 'buy_stop':
        case 'sell_stop':
        case 'buy_stop_limit':
        case 'sell_stop_limit': {
          const orderType: PendingOrderType = intent.action;
          const isStopLimit = orderType === 'buy_stop_limit' || orderType === 'sell_stop_limit';
          const side: TradeSide = intent.action.startsWith('buy') ? 'buy' : 'sell';
          if (intent.volume === undefined || !Number.isFinite(intent.volume) || intent.volume <= 0) {
            throw new Error(`Invalid order volume (${String(intent.volume)}) for ${intent.action}`);
          }
          const volume = intent.volume;
          if (intent.price === undefined || !Number.isFinite(intent.price) || intent.price <= 0) {
            throw new Error(`Missing valid price for ${intent.action}`);
          }
          const stopLimitPrice =
            intent.stopLimitPrice !== undefined && Number.isFinite(intent.stopLimitPrice) && intent.stopLimitPrice > 0
              ? intent.stopLimitPrice
              : undefined;
          if (isStopLimit && stopLimitPrice === undefined) {
            throw new Error(`Missing valid stop_limit_price for ${intent.action}`);
          }
          const expiration =
            intent.expiration !== undefined && Number.isFinite(intent.expiration) && intent.expiration > 0
              ? Math.floor(intent.expiration)
              : undefined;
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
              ...(stopLimitPrice !== undefined ? { price_limit: stopLimitPrice, stop_limit_price: stopLimitPrice } : {}),
              ...(expiration !== undefined ? { expiration, expiry: expiration } : {}),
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
              ...(stopLimitPrice !== undefined ? { price_limit: stopLimitPrice } : {}),
              ...(expiration !== undefined ? { expiration, expiry: expiration } : {}),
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
                    ...(stopLimitPrice !== undefined ? { price_limit: stopLimitPrice, stopLimitPrice } : {}),
                    ...(expiration !== undefined ? { expiration } : {}),
                    ...(sl !== undefined ? { sl, price_sl: sl } : {}),
                    ...(tp !== undefined ? { tp, price_tp: tp } : {}),
                    ...(botComment !== undefined ? { comment: botComment } : {}),
                    magic,
                    client_order_id: clientOrderId,
                  },
                  clientOrderId,
                );
              } catch (err) {
                if (!isRetryableTradeSocketTransportError(err) || isPermanentBrokerRejectionError(err)) throw err;
                pendingResult = await placePendingOrderFn(restReq);
              }
            } else {
              pendingResult = await placePendingOrderFn(restReq);
            }
          }

          const { ticket, price } = extractFillSummary(pendingResult);
          const ticketPart = ticket !== undefined ? ` #${ticket}` : '';
          bot.state.ordersSubmitted += 1;
          bot.state.lastError = null;
          bot.state.lastRejectionReason = null;
          bot.state.lastOrderNote = `${orderType.toUpperCase()} ${volume} ${symbol} @ ${intent.price}${ticketPart}`;
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          await this.recordExecutionResult(
            bot,
            {
              ...(intentId ? { intentId } : {}),
              action: intent.action,
              symbol,
              clientOrderId,
              ...(ticket !== undefined ? { ticket } : {}),
              price: price ?? intent.price,
              status: 'placed',
              latencyMs: Date.now() - startedAt,
              timestamp: Date.now(),
            },
            {
              type: 'modify',
              ...(intentId ? { intentId } : {}),
              ticket: preserveTicketRef(ticket),
              symbol,
              volume,
              price: price ?? intent.price,
              comment: botComment,
            },
            hookDepth,
          );
          break;
        }

        case 'close_by': {
          if (ticketRef === undefined || counterRef === undefined) {
            throw new Error(`Missing ticket or counter_ticket for ${intent.action}`);
          }
          await submitCloseBy(ticketRef, counterRef);
          bot.state.ordersSubmitted += 1;
          bot.state.lastError = null;
          bot.state.lastRejectionReason = null;
          bot.state.lastOrderNote = `CLOSE_BY #${String(ticketRef)} / #${String(counterRef)} (${symbol})`;
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          await this.recordExecutionResult(
            bot,
            {
              ...(intentId ? { intentId } : {}),
              action: intent.action,
              symbol,
              ticket: ticketRef,
              status: 'closed',
              latencyMs: Date.now() - startedAt,
              timestamp: Date.now(),
            },
            {
              type: 'close',
              ...(intentId ? { intentId } : {}),
              ticket: ticketRef,
              symbol,
              comment: botComment,
            },
            hookDepth,
          );
          break;
        }

        case 'close_side': {
          const targetSide = String(intent.side ?? '').trim().toLowerCase();
          if (targetSide !== 'buy' && targetSide !== 'sell') {
            throw new Error(`Invalid side (${String(intent.side)}) for close_side`);
          }
          const matching = selectBotScopedPositions(this.getOpenPositionsForSymbol(symbol), magic, intent)
            .filter((p) => String(p.side || '').trim().toLowerCase() === targetSide);
          if (matching.length === 0) {
            bot.state.lastOrderNote = `CLOSE_SIDE (${targetSide}) skipped: no owned positions for ${symbol}`;
            await this.recordExecutionResult(bot, {
              ...(intentId ? { intentId } : {}),
              action: intent.action,
              symbol,
              status: 'skipped',
              latencyMs: Date.now() - startedAt,
              timestamp: Date.now(),
            });
            return;
          }
          for (const pos of matching) {
            await submitClose(pos.ticket);
            bot.state.ordersSubmitted += 1;
          }
          bot.state.lastError = null;
          bot.state.lastRejectionReason = null;
          bot.state.lastOrderNote = `CLOSE_SIDE ${targetSide.toUpperCase()} ${matching.length} position(s) (${symbol})`;
          this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          await this.recordExecutionResult(
            bot,
            {
              ...(intentId ? { intentId } : {}),
              action: intent.action,
              symbol,
              ticket: matching[0].ticket,
              status: 'closed',
              latencyMs: Date.now() - startedAt,
              timestamp: Date.now(),
            },
            {
              type: 'close',
              ...(intentId ? { intentId } : {}),
              ticket: preserveTicketRef(matching[0].ticket),
              symbol,
              comment: botComment,
            },
            hookDepth,
          );
          break;
        }

        case 'close_partial': {
          if (intent.volume === undefined || !Number.isFinite(intent.volume) || intent.volume <= 0) {
            throw new Error(`Invalid close volume (${String(intent.volume)}) for close_partial`);
          }
          if (ticketRef !== undefined) {
            const closeRes = await submitClose(ticketRef, intent.volume);
            const { price } = extractFillSummary(closeRes);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CLOSE_PARTIAL #${String(ticketRef)} ${intent.volume} (${symbol})`;
            this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
            dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
            await this.recordExecutionResult(
              bot,
              {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                ticket: ticketRef,
                ...(price !== undefined ? { price } : {}),
                filledVolume: intent.volume,
                status: 'closed',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              },
              {
                type: 'close',
                ...(intentId ? { intentId } : {}),
                ticket: ticketRef,
                symbol,
                volume: intent.volume,
                price,
                comment: botComment,
              },
              hookDepth,
            );
          } else {
            const openPositions = selectBotScopedPositions(this.getOpenPositionsForSymbol(symbol), magic, intent);
            if (openPositions.length === 0) {
              bot.state.lastOrderNote = `CLOSE_PARTIAL skipped: no open position for ${symbol}`;
              await this.recordExecutionResult(bot, {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                status: 'skipped',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              });
              return;
            }
            const first = openPositions[0];
            const vol = first.volume > 0 ? Math.min(intent.volume, first.volume) : intent.volume;
            const closeRes = await submitClose(first.ticket, vol);
            const { price } = extractFillSummary(closeRes);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CLOSE_PARTIAL #${String(first.ticket)} ${vol} (${symbol})`;
            this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
            dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
            await this.recordExecutionResult(
              bot,
              {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                ticket: first.ticket,
                ...(price !== undefined ? { price } : {}),
                filledVolume: vol,
                status: 'closed',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              },
              {
                type: 'close',
                ...(intentId ? { intentId } : {}),
                ticket: preserveTicketRef(first.ticket),
                symbol,
                volume: vol,
                price,
                comment: botComment,
              },
              hookDepth,
            );
          }
          break;
        }

        case 'close': {
          if (ticketRef !== undefined && counterRef !== undefined) {
            await submitCloseBy(ticketRef, counterRef);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CLOSE_BY #${String(ticketRef)} / #${String(counterRef)} (${symbol})`;
            this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
            dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
            await this.recordExecutionResult(
              bot,
              {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                ticket: ticketRef,
                status: 'closed',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              },
              {
                type: 'close',
                ...(intentId ? { intentId } : {}),
                ticket: ticketRef,
                symbol,
                comment: botComment,
              },
              hookDepth,
            );
            break;
          }
          if (intent.volume !== undefined && (!Number.isFinite(intent.volume) || intent.volume <= 0)) {
            throw new Error(`Invalid close volume (${String(intent.volume)}) for ${intent.action}`);
          }
          if (ticketRef !== undefined) {
            const closeRes = await submitClose(ticketRef, intent.volume);
            const { price } = extractFillSummary(closeRes);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CLOSE #${String(ticketRef)} (${symbol})`;
            this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
            dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
            await this.recordExecutionResult(
              bot,
              {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                ticket: ticketRef,
                ...(price !== undefined ? { price } : {}),
                ...(intent.volume !== undefined ? { filledVolume: intent.volume } : {}),
                status: 'closed',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              },
              {
                type: 'close',
                ...(intentId ? { intentId } : {}),
                ticket: ticketRef,
                symbol,
                volume: intent.volume,
                price,
                comment: botComment,
              },
              hookDepth,
            );
          } else {
            const openPositions = selectBotScopedPositions(this.getOpenPositionsForSymbol(symbol), magic, intent);
            if (openPositions.length === 0) {
              bot.state.lastOrderNote = `CLOSE skipped: no open position for ${symbol}`;
              await this.recordExecutionResult(bot, {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                status: 'skipped',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              });
              return;
            }
            let closedTicket: number | string = openPositions[0].ticket;
            let closedVol = intent.volume;
            if (intent.volume && intent.volume > 0) {
              const first = openPositions[0];
              const vol = first.volume > 0 ? Math.min(intent.volume, first.volume) : intent.volume;
              await submitClose(first.ticket, vol);
              closedTicket = first.ticket;
              closedVol = vol;
              bot.state.ordersSubmitted += 1;
            } else {
              for (const pos of openPositions) {
                await submitClose(pos.ticket);
                closedTicket = pos.ticket;
                closedVol = pos.volume;
                bot.state.ordersSubmitted += 1;
              }
            }
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CLOSE ${symbol}`;
            this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
            dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
            await this.recordExecutionResult(
              bot,
              {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                ticket: closedTicket,
                filledVolume: closedVol,
                status: 'closed',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              },
              {
                type: 'close',
                ...(intentId ? { intentId } : {}),
                ticket: preserveTicketRef(closedTicket),
                symbol,
                volume: closedVol,
                comment: botComment,
              },
              hookDepth,
            );
          }
          break;
        }

        case 'close_all': {
          const openPositions = selectBotScopedPositions(this.getOpenPositionsForSymbol(symbol), magic, intent);
          if (openPositions.length === 0) {
            bot.state.lastOrderNote = `CLOSE_ALL skipped: no owned open positions for ${symbol}`;
            await this.recordExecutionResult(bot, {
              ...(intentId ? { intentId } : {}),
              action: intent.action,
              symbol,
              status: 'skipped',
              latencyMs: Date.now() - startedAt,
              timestamp: Date.now(),
            });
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
          await this.recordExecutionResult(
            bot,
            {
              ...(intentId ? { intentId } : {}),
              action: intent.action,
              symbol,
              ticket: openPositions[0].ticket,
              status: 'closed',
              latencyMs: Date.now() - startedAt,
              timestamp: Date.now(),
            },
            {
              type: 'close',
              ...(intentId ? { intentId } : {}),
              ticket: preserveTicketRef(openPositions[0].ticket),
              symbol,
              comment: botComment,
            },
            hookDepth,
          );
          break;
        }

        case 'modify': {
          const changes: ModifyPositionRequest = {
            ...(intent.sl !== undefined && Number.isFinite(intent.sl) ? { price_sl: intent.sl } : {}),
            ...(intent.tp !== undefined && Number.isFinite(intent.tp) ? { price_tp: intent.tp } : {}),
            ...(intent.comment ? { comment: intent.comment } : {}),
          };
          const pendingOrders = this.getPendingOrdersForSymbol(symbol);
          const hasPendingPriceMod =
            (intent.price !== undefined && Number.isFinite(intent.price) && intent.price > 0)
            || (intent.stopLimitPrice !== undefined && Number.isFinite(intent.stopLimitPrice) && intent.stopLimitPrice > 0)
            || (intent.expiration !== undefined && Number.isFinite(intent.expiration) && intent.expiration > 0);
          const pendingChanges: ModifyPendingOrderRequest = {
            ...(intent.price !== undefined && Number.isFinite(intent.price) && intent.price > 0
              ? { price: intent.price }
              : {}),
            ...(intent.stopLimitPrice !== undefined && Number.isFinite(intent.stopLimitPrice) && intent.stopLimitPrice > 0
              ? { price_limit: intent.stopLimitPrice }
              : {}),
            ...(intent.sl !== undefined && Number.isFinite(intent.sl) ? { price_sl: intent.sl } : {}),
            ...(intent.tp !== undefined && Number.isFinite(intent.tp) ? { price_tp: intent.tp } : {}),
            ...(intent.expiration !== undefined && Number.isFinite(intent.expiration) && intent.expiration > 0
              ? { expiration: Math.floor(intent.expiration), expiry: Math.floor(intent.expiration) }
              : {}),
            ...(intent.comment ? { comment: intent.comment } : {}),
          };

          if (ticketRef !== undefined) {
            const matchesPending = pendingOrders.some((o) => String(o.ticket) === String(ticketRef));
            if (matchesPending || hasPendingPriceMod) {
              await submitModifyPending(ticketRef, pendingChanges);
            } else {
              await submitModify(ticketRef, changes);
            }
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `MODIFY #${String(ticketRef)} (${symbol})`;
            this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
            dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
            await this.recordExecutionResult(
              bot,
              {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                ticket: ticketRef,
                ...(intent.price !== undefined ? { price: intent.price } : {}),
                status: 'modified',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              },
              {
                type: 'modify',
                ...(intentId ? { intentId } : {}),
                ticket: ticketRef,
                symbol,
                price: intent.price,
                comment: botComment,
              },
              hookDepth,
            );
          } else {
            const openPositions = selectBotScopedPositions(this.getOpenPositionsForSymbol(symbol), magic, intent);
            if (openPositions.length === 0) {
              bot.state.lastOrderNote = `MODIFY skipped: no open positions for ${symbol}`;
              await this.recordExecutionResult(bot, {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                status: 'skipped',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              });
              return;
            }
            for (const pos of openPositions) {
              await submitModify(pos.ticket, changes);
              bot.state.ordersSubmitted += 1;
            }
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `MODIFY ${openPositions.length} position(s) (${symbol})`;
            this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
            dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
            await this.recordExecutionResult(
              bot,
              {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                ticket: openPositions[0].ticket,
                status: 'modified',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              },
              {
                type: 'modify',
                ...(intentId ? { intentId } : {}),
                ticket: preserveTicketRef(openPositions[0].ticket),
                symbol,
                comment: botComment,
              },
              hookDepth,
            );
          }
          break;
        }

        case 'cancel': {
          if (ticketRef !== undefined) {
            await submitCancel(ticketRef);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CANCEL #${String(ticketRef)} (${symbol})`;
            this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
            dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
            await this.recordExecutionResult(
              bot,
              {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                ticket: ticketRef,
                status: 'cancelled',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              },
              {
                type: 'cancel',
                ...(intentId ? { intentId } : {}),
                ticket: ticketRef,
                symbol,
                comment: botComment,
              },
              hookDepth,
            );
          } else {
            const pending = selectBotScopedOrders(this.getPendingOrdersForSymbol(symbol), magic, intent);
            if (pending.length === 0) {
              bot.state.lastOrderNote = `CANCEL skipped: no pending order for ${symbol}`;
              await this.recordExecutionResult(bot, {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                status: 'skipped',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              });
              return;
            }
            await submitCancel(pending[0].ticket);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastRejectionReason = null;
            bot.state.lastOrderNote = `CANCEL #${pending[0].ticket} (${symbol})`;
            this.botLog(bot, 'info', `Algo "${bot.state.name}": ${bot.state.lastOrderNote}`);
            dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
            await this.recordExecutionResult(
              bot,
              {
                ...(intentId ? { intentId } : {}),
                action: intent.action,
                symbol,
                ticket: pending[0].ticket,
                status: 'cancelled',
                latencyMs: Date.now() - startedAt,
                timestamp: Date.now(),
              },
              {
                type: 'cancel',
                ...(intentId ? { intentId } : {}),
                ticket: preserveTicketRef(pending[0].ticket),
                symbol,
                comment: botComment,
              },
              hookDepth,
            );
          }
          break;
        }

        case 'cancel_all': {
          const pending = selectBotScopedOrders(this.getPendingOrdersForSymbol(symbol), magic, intent);
          if (pending.length === 0) {
            bot.state.lastOrderNote = `CANCEL_ALL skipped: no owned pending orders for ${symbol}`;
            await this.recordExecutionResult(bot, {
              ...(intentId ? { intentId } : {}),
              action: intent.action,
              symbol,
              status: 'skipped',
              latencyMs: Date.now() - startedAt,
              timestamp: Date.now(),
            });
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
          await this.recordExecutionResult(
            bot,
            {
              ...(intentId ? { intentId } : {}),
              action: intent.action,
              symbol,
              ticket: pending[0].ticket,
              status: 'cancelled',
              latencyMs: Date.now() - startedAt,
              timestamp: Date.now(),
            },
            {
              type: 'cancel',
              ...(intentId ? { intentId } : {}),
              ticket: preserveTicketRef(pending[0].ticket),
              symbol,
              comment: botComment,
            },
            hookDepth,
          );
          break;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const rejectCode = extractRejectCode(err);
      bot.state.ordersRejected += 1;
      bot.state.lastError = msg;
      bot.state.lastRejectionReason = msg;
      bot.state.lastOrderNote = `REJECTED (${intent.action.toUpperCase()}): ${msg}`;
      this.botLog(bot, 'error', `Algo "${bot.state.name}" (${symbol}): ${bot.state.lastOrderNote}`);
      dispatchOrderFeedback(`Algo "${bot.state.name}": ${bot.state.lastOrderNote}`, 'error');
      await this.recordExecutionResult(
        bot,
        {
          ...(intentId ? { intentId } : {}),
          action: intent.action,
          symbol,
          ...(ticketRef !== undefined ? { ticket: ticketRef } : {}),
          status: 'rejected',
          ...(rejectCode ? { rejectCode } : {}),
          rejectReason: msg,
          latencyMs: Date.now() - startedAt,
          timestamp: Date.now(),
        },
        {
          type: 'reject',
          ...(intentId ? { intentId } : {}),
          ...(ticketRef !== undefined ? { ticket: ticketRef } : {}),
          symbol,
          volume: intent.volume ?? 0,
          price: intent.price,
          comment: msg,
        },
        hookDepth,
      );
    }
  }
}

export const localAlgoRunner = new LocalAlgoRunnerManager();
