import { enqueueSnapshotTick } from '../../services/liveTickDispatcher';
import {
  composeDailyChangeQuoteContext,
  readDailyChangeLastPrice,
  readDailyChangePercent,
  readDailyChangeInput,
  readDailyChangePreviousClose,
  resolveDailyChangePercent,
  type DailyChangeInput,
} from '../../utils/dailyChange';
import {
  readRegisteredSymbolPriceSpec,
  resolveDailyChangePriceMode,
} from '../../services/dailyChangePriceModeRegistry';
import { isStaleQuoteErrorMessage } from '../../utils/marketWatchSource';
import { readQuoteSessionRange } from '../../utils/quoteSessionRange';
import { readQuoteTradingStatus } from '../../utils/quoteTradingStatus';
import { getPipSizeFromDigits, resolveSpecDigits } from '../../utils/symbolUtils';
import {
  buildSpreadMarkupMap,
  normalizeSpreadMarkupSymbol,
  readNonNegativeSpreadPoints,
  readSignedSpreadPoints,
  readSpreadMarkupPoints,
  type SpreadMarkupMap,
} from '../../utils/spreadMarkup';
import {
  resolveTickFromLookup,
  retainSameQuoteDayDisplayFields,
  useAppStore,
  type Tick as AppTick,
} from '../../store/useAppStore';
import { type Tick } from '../../store/useMarketDataStore';
import type {
  LiveOrderBook,
  MarketInstrument,
  OrderBookLevel,
  StaleQuoteFailure,
} from './marketDataTypes';

export const normalizeSymbol = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toUpperCase() : '';

export const uniqueSymbols = (symbols: unknown[]): string[] =>
  Array.from(new Set(symbols.map(normalizeSymbol).filter(Boolean)));

export const toNumber = (value: unknown, fallback = 0): number => {
  const next = Number(value);
  return Number.isFinite(next) ? next : fallback;
};

export const toOptionalNumber = (value: unknown): number | undefined => {
  const next = Number(value);
  return Number.isFinite(next) ? next : undefined;
};

const timestampToMs = (value: unknown): number => {
  const raw = toNumber(value, Date.now());
  return raw > 1_000_000_000_000 ? raw : raw * 1000;
};

const sourceTimestampToMs = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const raw = Number(value);
  if (Number.isFinite(raw) && raw > 0) {
    // FIX: Normalize broker epoch units while keeping receipt-time fallback
    // separate from authoritative event time.
    if (raw >= 100_000_000_000_000_000) return raw / 1_000_000;
    if (raw >= 100_000_000_000_000) return raw / 1_000;
    return raw >= 100_000_000_000 ? raw : raw * 1_000;
  }
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const SOURCE_TIMESTAMP_KEYS = [
  'sourceTimestamp', 'source_timestamp', 'timestamp', 'timestamp_ms', 'timestampMs',
  'time', 'time_ms', 'timeMs', 'time_msc', 'timeMsc', 'tick_timestamp',
  'tickTimestamp', 'event_time', 'eventTime', 'server_time', 'serverTime',
] as const;

const readRecordSourceTimestamp = (record: Record<string, unknown> | undefined): number | undefined => {
  if (!record) return undefined;
  for (let i = 0; i < SOURCE_TIMESTAMP_KEYS.length; i += 1) {
    const normalized = sourceTimestampToMs(record[SOURCE_TIMESTAMP_KEYS[i]]);
    if (normalized !== undefined) return normalized;
  }
  return undefined;
};

export const readSourceTimestamp = (...records: Array<Record<string, unknown> | undefined>): number | undefined => {
  for (let i = 0; i < records.length; i += 1) {
    const normalized = readRecordSourceTimestamp(records[i]);
    if (normalized !== undefined) return normalized;
  }
  return undefined;
};

const readSourceTimestampFromContext = (
  payload: Record<string, unknown>,
  envelopes: readonly Record<string, unknown>[],
): number | undefined => {
  const direct = readRecordSourceTimestamp(payload);
  if (direct !== undefined) return direct;
  for (let i = 0; i < envelopes.length; i += 1) {
    const normalized = readRecordSourceTimestamp(envelopes[i]);
    if (normalized !== undefined) return normalized;
  }
  return undefined;
};

interface QuotePayloadContext {
  payload: Record<string, unknown>;
  /** Nearest wrapper first, followed by progressively outer wrappers. */
  envelopes: readonly Record<string, unknown>[];
}

const QUOTE_CONTAINER_KEYS = ['data', 'quote', 'tick', 'payload', 'message'] as const;
const EMPTY_ENVELOPES: readonly Record<string, unknown>[] = [];

const DAILY_OPEN_KEYS = ['daily_open', 'dailyOpen', 'open', 'open_price', 'openPrice'] as const;
const CLOSE_KEYS = ['close', 'close_price', 'closePrice'] as const;
const VOLUME_KEYS = [
  'volume',
  'volume_24h',
  'volume24h',
  'tick_volume',
  'tickVolume',
  'real_volume',
  'realVolume',
] as const;
const BID_VOLUME_KEYS = ['bid_size', 'bidSize', 'bid_volume', 'bidVolume'] as const;
const ASK_VOLUME_KEYS = ['ask_size', 'askSize', 'ask_volume', 'askVolume'] as const;
const LP_KEYS = ['lp', 'provider', 'liquidity_provider', 'liquidityProvider', 'lp_name', 'lpName'] as const;
const HIGH_KEYS = ['high'] as const;
const LOW_KEYS = ['low'] as const;
const HIGH_24H_KEYS = ['high24h', 'high_24h'] as const;
const LOW_24H_KEYS = ['low24h', 'low_24h'] as const;

const asQuoteRecord = (value: unknown): Record<string, unknown> | undefined => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
);

const hasDirectBidAsk = (record: Record<string, unknown>): boolean => (
  record.bid !== undefined
  || record.ask !== undefined
);

const hasDirectLast = (record: Record<string, unknown>): boolean => (
  record.last !== undefined
  || record.last_price !== undefined
  || record.lastPrice !== undefined
);

const getQuotePayloadContext = (
  value: unknown,
  envelopes: readonly Record<string, unknown>[] = EMPTY_ENVELOPES,
): QuotePayloadContext | undefined => {
  const record = asQuoteRecord(value);
  if (!record) return undefined;

  for (let i = 0; i < QUOTE_CONTAINER_KEYS.length; i += 1) {
    const nested = asQuoteRecord(record[QUOTE_CONTAINER_KEYS[i]]);
    if (!nested) continue;
    const nestedContext = getQuotePayloadContext(
      nested,
      envelopes.length === 0 ? [record] : [record, ...envelopes],
    );
    if (
      nestedContext
      && (hasDirectBidAsk(nestedContext.payload) || hasDirectLast(nestedContext.payload))
    ) {
      return nestedContext;
    }
  }

  if (hasDirectBidAsk(record)) return { payload: record, envelopes };
  if (hasDirectLast(record)) return { payload: record, envelopes };
  return { payload: record, envelopes };
};

export const getSourceTickTimestamp = (raw: unknown): number | undefined => {
  const context = getQuotePayloadContext(raw);
  if (!context) return undefined;

  // FIX: Accept the timestamp aliases emitted by MT gateways and retain the
  // distinction between server event time and local receipt time.
  return readSourceTimestampFromContext(context.payload, context.envelopes);
};

/**
 * Spread in pips from broker precision only. Digits come from the registered
 * broker catalog first, then the caller's instrument sources (e.g. the spread
 * markup entry's digits). Returns null when no broker digits are known; the
 * pip factor is never guessed from the symbol name (TERM-DIGITS-WL).
 */
export const getSpreadPips = (
  symbol: string,
  spread: number,
  ...digitsSources: unknown[]
): number | null => {
  const digits = resolveSpecDigits(readRegisteredSymbolPriceSpec(symbol).digits, ...digitsSources);
  const pipSize = getPipSizeFromDigits(digits);
  if (pipSize === null || !Number.isFinite(spread)) return null;
  // The terminal's single pip rule (shared with spread display and chart).
  return spread / pipSize;
};

const TRUE_VALUES = new Set(['1', 'true', 'yes', 'y', 'on', 'enabled', 'enable', 'active', 'available', 'tradable', 'trading']);
const FALSE_VALUES = new Set(['0', 'false', 'no', 'n', 'off', 'disabled', 'disable', 'inactive', 'suspended', 'halted', 'blocked', 'readonly', 'read_only', 'deleted', 'delisted', 'expired', 'close_only']);

const hasOwn = (value: unknown, key: string): boolean =>
  Boolean(value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, key));

export const parseBooleanish = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    if (value === 0) return false;
    if (value === 1) return true;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!normalized) return undefined;
    if (TRUE_VALUES.has(normalized)) return true;
    if (FALSE_VALUES.has(normalized)) return false;
  }
  return undefined;
};

export const normalizeInstrumentEnabled = (raw: unknown): boolean | undefined => {
  const record = asQuoteRecord(raw) ?? {};
  const enabledKeys = ['trading_enabled', 'tradingEnabled', 'enabled', 'is_enabled', 'isEnabled'];

  for (const key of enabledKeys) {
    if (!hasOwn(record, key)) continue;
    const parsed = parseBooleanish(record[key]);
    if (parsed !== undefined) return parsed;
  }

  if (hasOwn(record, 'status')) {
    return parseBooleanish(record.status);
  }

  return undefined;
};

const readOptionalInstrumentNumber = (raw: unknown, keys: readonly string[]): number | undefined => {
  const record = asQuoteRecord(raw);
  if (!record) return undefined;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (!hasOwn(record, key)) continue;
    const value = record[key];
    if (value === null || value === undefined || value === '') continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const readOptionalInstrumentString = (raw: unknown, keys: readonly string[]): string | undefined => {
  const record = asQuoteRecord(raw);
  if (!record) return undefined;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (!hasOwn(record, key)) continue;
    const value = record[key];
    if (typeof value !== 'string') continue;
    const normalized = value.trim();
    if (normalized) return normalized;
  }
  return undefined;
};

export const snapshotBrokerSpecification = (raw: unknown): Readonly<Record<string, unknown>> | undefined => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;

  // API responses are JSON records. Copy and freeze the top-level row so later
  // adapter work cannot mutate the catalog object retained for Specification.
  // Nested broker sections remain intact for alias-aware readers.
  return Object.freeze({ ...(raw as Record<string, unknown>) });
};

export const normalizeInstrument = (raw: unknown): MarketInstrument | null => {
  const record = asQuoteRecord(raw) ?? {};
  const symbol = normalizeSymbol(record.symbol ?? record.name ?? record.id ?? raw);
  if (!symbol) return null;

  return {
    symbol,
    brokerSpecification: snapshotBrokerSpecification(raw),
    description: (record.description ?? record.display_name ?? record.name) as string | undefined,
    category: (record.category ?? record.asset_class ?? record.type) as string | undefined,
    digits: readOptionalInstrumentNumber(raw, ['digits']),
    bid: readOptionalInstrumentNumber(raw, ['bid']),
    ask: readOptionalInstrumentNumber(raw, ['ask']),
    spread: readOptionalInstrumentNumber(raw, ['spread']),
    contractSize: readOptionalInstrumentNumber(raw, ['contract_size', 'contractSize']),
    tickSize: readOptionalInstrumentNumber(raw, ['tick_size', 'tickSize', 'point_size', 'pointSize', 'point']),
    minVolume: readOptionalInstrumentNumber(raw, ['min_volume', 'volume_min', 'minVolume', 'min_lot', 'minLot']),
    maxVolume: readOptionalInstrumentNumber(raw, ['max_volume', 'volume_max', 'maxVolume', 'max_lot', 'maxLot']),
    volumeStep: readOptionalInstrumentNumber(raw, ['volume_step', 'volumeStep', 'lot_step', 'lotStep']),
    marginRate: readOptionalInstrumentNumber(raw, ['margin_rate', 'marginRate', 'initial_margin', 'initialMargin']),
    swapLong: readOptionalInstrumentNumber(raw, ['swap_long', 'swapLong']),
    swapShort: readOptionalInstrumentNumber(raw, ['swap_short', 'swapShort']),
    commission: readOptionalInstrumentNumber(raw, ['commission', 'commission_per_lot', 'commissionPerLot']),
    tradingEnabled: normalizeInstrumentEnabled(raw),
    // FIX: Catalog quote seeds retain source time only when the backend sends it.
    timestamp: readSourceTimestamp(record),
    spreadMarkup: readSpreadMarkupPoints(record),
    fixedSpreadPoints: readNonNegativeSpreadPoints(record, ['fixed_spread_points', 'fixedSpreadPoints']),
    spreadBalancePoints: readSignedSpreadPoints(record, ['spread_balance_points', 'spreadBalancePoints']),
    spreadDiffPoints: readSignedSpreadPoints(record, ['spread_diff_points', 'spreadDiffPoints', 'spread_diff', 'spreadDiff']),
    spreadDiffBalancePoints: readSignedSpreadPoints(record, ['spread_diff_balance_points', 'spreadDiffBalancePoints', 'spread_diff_balance', 'spreadDiffBalance']),
  };
};

/**
 * Markup of the account's own catalogue rows. Tick size/digits fall back to
 * the merged (public-enriched) row, but the markup itself never comes from
 * the public catalogue.
 */
export const buildAccountSpreadMarkupMap = (
  authorizedCatalog: readonly MarketInstrument[],
  accountUniverse: readonly MarketInstrument[],
): SpreadMarkupMap => {
  const universeBySymbol = new Map(
    accountUniverse.map((instrument) => [normalizeSpreadMarkupSymbol(instrument.symbol), instrument]),
  );
  return buildSpreadMarkupMap(authorizedCatalog.map((instrument) => {
    const merged = universeBySymbol.get(normalizeSpreadMarkupSymbol(instrument.symbol));
    return {
      symbol: instrument.symbol,
      spreadMarkup: instrument.spreadMarkup,
      fixedSpreadPoints: instrument.fixedSpreadPoints,
      spreadBalancePoints: instrument.spreadBalancePoints,
      spreadDiffPoints: instrument.spreadDiffPoints,
      spreadDiffBalancePoints: instrument.spreadDiffBalancePoints,
      tickSize: instrument.tickSize ?? merged?.tickSize,
      digits: instrument.digits ?? merged?.digits,
    };
  }));
};

export const normalizeTick = (raw: unknown, fallbackSymbol?: string): (Tick & Partial<AppTick>) | null => {
  const payloadContext = getQuotePayloadContext(raw);
  if (!payloadContext) return null;
  const { payload, envelopes } = payloadContext;
  let symbol = normalizeSymbol(payload.symbol);
  if (!symbol && envelopes.length > 0) {
    for (let i = 0; i < envelopes.length; i += 1) {
      const candidateSymbol = normalizeSymbol(envelopes[i].symbol);
      if (candidateSymbol) {
        symbol = candidateSymbol;
        break;
      }
    }
  }
  if (!symbol) symbol = normalizeSymbol(fallbackSymbol);
  if (!symbol) return null;

  const outerEnvelopes = envelopes.length > 1 ? envelopes.slice(1) : EMPTY_ENVELOPES;
  const dailyChangeContext = composeDailyChangeQuoteContext(
    payload,
    envelopes[0],
    outerEnvelopes,
  );
  const last = readDailyChangeLastPrice(dailyChangeContext);
  const priceMode = resolveDailyChangePriceMode(
    payload,
    symbol,
    envelopes[0],
    outerEnvelopes,
  );
  const bid = toNumber(payload.bid);
  const ask = toNumber(payload.ask, bid);
  const dailyInput = readDailyChangeInput(
    dailyChangeContext === payload || Object.is(dailyChangeContext.bid, payload.bid)
      ? dailyChangeContext
      : { ...dailyChangeContext, bid: payload.bid },
    priceMode,
  );
  // Preserve Last-only data as metadata. Zero sides keep it non-executable and
  // let the dispatcher exclude it from market/OHLC paths.
  if (bid <= 0 && ask <= 0 && dailyInput.last === undefined
    && dailyInput.previousClose === undefined && dailyInput.settlement === undefined
    && dailyInput.upstreamPercent === undefined && dailyInput.upstreamChange === undefined
    && dailyInput.status === undefined && dailyInput.sessionId === undefined) return null;

  const spread = toNumber(payload.spread, ask - bid);
  const previousClose = readDailyChangePreviousClose(dailyChangeContext);
  const dailyOpen = readOptionalInstrumentNumber(payload, DAILY_OPEN_KEYS);
  const close = readOptionalInstrumentNumber(payload, CLOSE_KEYS) ?? previousClose;
  const volume = readOptionalInstrumentNumber(payload, VOLUME_KEYS);
  const top = asQuoteRecord(payload.top);
  const bidVolume = (top ? readOptionalInstrumentNumber(top, BID_VOLUME_KEYS) : undefined)
    ?? readOptionalInstrumentNumber(payload, BID_VOLUME_KEYS);
  const askVolume = (top ? readOptionalInstrumentNumber(top, ASK_VOLUME_KEYS) : undefined)
    ?? readOptionalInstrumentNumber(payload, ASK_VOLUME_KEYS);
  const lp = readOptionalInstrumentString(payload, LP_KEYS);
  const session = asQuoteRecord(payload.session);
  const high = readOptionalInstrumentNumber(payload, HIGH_KEYS);
  const low = readOptionalInstrumentNumber(payload, LOW_KEYS);
  const sessionHigh = Math.max(
    session ? toNumber(session.high_bid) : 0,
    session ? toNumber(session.high_ask) : 0,
    high ?? 0,
  );
  let sessionLow: number | undefined;
  if (session) {
    const lowBid = toNumber(session.low_bid);
    if (lowBid > 0) sessionLow = lowBid;
    const lowAsk = toNumber(session.low_ask);
    if (lowAsk > 0 && (sessionLow === undefined || lowAsk < sessionLow)) sessionLow = lowAsk;
  }
  if (low !== undefined && low > 0 && (sessionLow === undefined || low < sessionLow)) {
    sessionLow = low;
  }
  const sourceTimestamp = readSourceTimestampFromContext(payload, envelopes);
  const tradingStatus = readQuoteTradingStatus(payload);

  return {
    symbol,
    bid,
    ask,
    spread,
    timestamp: sourceTimestamp ?? Date.now(),
    sourceTimestamp,
    ...(tradingStatus ? { tradingStatus } : {}),
    lp,
    volume,
    ...(bidVolume !== undefined && bidVolume > 0 ? { bidVolume } : {}),
    ...(askVolume !== undefined && askVolume > 0 ? { askVolume } : {}),
    last,
    dailyChangeInput: dailyInput,
    dailyChange: resolveDailyChangePercent(
      readDailyChangePercent(dailyChangeContext),
      bid,
      previousClose,
      dailyChangeContext,
      priceMode,
    ),
    high24h: readOptionalInstrumentNumber(payload, HIGH_24H_KEYS) ?? (sessionHigh || undefined),
    low24h: readOptionalInstrumentNumber(payload, LOW_24H_KEYS) ?? sessionLow,
    high,
    low,
    ...readQuoteSessionRange(payload),
    open: dailyOpen,
    close,
  };
};

const withTotals = (levels: unknown[]): OrderBookLevel[] => {
  let runningTotal = 0;
  return levels
    .map((level) => {
      const record = asQuoteRecord(level);
      const price = toNumber(Array.isArray(level) ? level[0] : (record?.price ?? record?.rate));
      const volume = toNumber(
        Array.isArray(level)
          ? level[1]
          : (record?.volume ?? record?.size ?? record?.qty ?? record?.quantity ?? record?.amount ?? record?.lots),
      );
      runningTotal += volume;
      return { price, volume, total: toNumber(record?.total, runningTotal) };
    })
    .filter((level) => level.price > 0 && level.volume >= 0);
};

const extractBookSidesFromEntries = (entries: unknown[]): { bids: unknown[]; asks: unknown[] } => {
  const bids: Array<{ price: number; volume: number }> = [];
  const asks: Array<{ price: number; volume: number }> = [];
  for (const item of entries) {
    const entry = asQuoteRecord(item);
    if (!entry) continue;
    const rawSide = String(entry.side ?? entry.entry_type ?? entry.entryType ?? entry.type ?? '')
      .trim()
      .toLowerCase();
    const price = toNumber(entry.price ?? entry.rate);
    const volume = toNumber(
      entry.volume ?? entry.size ?? entry.qty ?? entry.quantity ?? entry.amount ?? entry.lots,
    );
    if (price <= 0 || volume < 0) continue;
    if (rawSide === 'bid' || rawSide === 'buy' || rawSide === '0') {
      bids.push({ price, volume });
    } else if (rawSide === 'ask' || rawSide === 'offer' || rawSide === 'sell' || rawSide === '1') {
      asks.push({ price, volume });
    }
  }
  bids.sort((a, b) => b.price - a.price);
  asks.sort((a, b) => a.price - b.price);
  return { bids, asks };
};

export const normalizeOrderBook = (raw: unknown, fallbackSymbol?: string): LiveOrderBook | null => {
  const record = asQuoteRecord(raw) ?? {};
  const data = asQuoteRecord(record.data);
  const payload = asQuoteRecord(data?.orderBook)
    ?? asQuoteRecord(data?.depth)
    ?? data
    ?? asQuoteRecord(record.orderBook)
    ?? asQuoteRecord(record.depth)
    ?? record;
  const symbol = normalizeSymbol(payload.symbol ?? record.symbol ?? fallbackSymbol);
  let rawBids: unknown[] = Array.isArray(payload.bids) ? payload.bids : [];
  let rawAsks: unknown[] = Array.isArray(payload.asks) ? payload.asks : [];

  if (rawBids.length === 0 && rawAsks.length === 0) {
    const entryList = Array.isArray(payload.entries)
      ? payload.entries
      : Array.isArray(payload.levels)
        ? payload.levels
        : null;
    if (entryList) {
      const split = extractBookSidesFromEntries(entryList);
      rawBids = split.bids;
      rawAsks = split.asks;
    }
  }

  if (rawBids.length === 0 && rawAsks.length === 0) {
    const top = asQuoteRecord(payload.top) ?? payload;
    const topBid = toNumber(top.bid ?? payload.bid);
    const topAsk = toNumber(top.ask ?? payload.ask);
    const topBidVolume = readOptionalInstrumentNumber(top, ['bid_size', 'bidSize', 'bid_volume', 'bidVolume'])
      ?? readOptionalInstrumentNumber(payload, ['bid_size', 'bidSize', 'bid_volume', 'bidVolume']);
    const topAskVolume = readOptionalInstrumentNumber(top, ['ask_size', 'askSize', 'ask_volume', 'askVolume'])
      ?? readOptionalInstrumentNumber(payload, ['ask_size', 'askSize', 'ask_volume', 'askVolume']);
    if (topBid > 0 && topBidVolume !== undefined && topBidVolume > 0) {
      rawBids = [{ price: topBid, volume: topBidVolume }];
    }
    if (topAsk > 0 && topAskVolume !== undefined && topAskVolume > 0) {
      rawAsks = [{ price: topAsk, volume: topAskVolume }];
    }
  }

  const bids = withTotals(rawBids);
  const asks = withTotals(rawAsks);
  if (!symbol || (bids.length === 0 && asks.length === 0)) return null;

  const bestBid = bids[0]?.price ?? 0;
  const bestAsk = asks[0]?.price ?? 0;
  const spread = bestBid > 0 && bestAsk > 0 ? bestAsk - bestBid : 0;

  return {
    symbol,
    bids,
    asks,
    spread,
    spreadPips: getSpreadPips(symbol, spread),
    timestamp: timestampToMs(payload.timestamp ?? payload.time ?? record.timestamp),
  };
};

export const upsertTick = (tick: Tick & Partial<AppTick>): void => {
  // REST and catalogue snapshots: their quote may be old, so they never stamp feed activity.
  enqueueSnapshotTick(tick.symbol, tick);
};

const hasUsablePrice = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const hasDailyChangeSessionMetadata = (input: DailyChangeInput | undefined): boolean => Boolean(
  input && (
    input.previousClose !== undefined
    || input.settlement !== undefined
    || input.upstreamPercent !== undefined
    || input.upstreamChange !== undefined
    || input.status !== undefined
    || input.sessionId !== undefined
    || input.sessionStart !== undefined
    || input.sessionEnd !== undefined
    || input.adjustment !== undefined
    || input.referenceAdjustment !== undefined
    || input.referenceMode !== undefined
    || input.referenceAsOf !== undefined
    || input.referenceSessionId !== undefined
    || input.referenceProvider !== undefined
    || input.provider !== undefined
    || input.negativeConvention !== undefined
  ),
);

export const hasSessionSnapshotFields = (tick: Pick<
  Tick & Partial<AppTick>,
  'open' | 'close' | 'bidHigh' | 'bidLow' | 'askHigh' | 'askLow' | 'high' | 'low' | 'high24h' | 'low24h' | 'dailyChange' | 'dailyChangeInput'
>): boolean => (
  tick.open !== undefined
  || tick.close !== undefined
  || tick.bidHigh !== undefined
  || tick.bidLow !== undefined
  || tick.askHigh !== undefined
  || tick.askLow !== undefined
  || tick.high !== undefined
  || tick.low !== undefined
  || tick.high24h !== undefined
  || tick.low24h !== undefined
  || tick.dailyChange !== undefined
  || hasDailyChangeSessionMetadata(tick.dailyChangeInput)
);

const DAILY_CHANGE_METADATA_KEYS: readonly (keyof DailyChangeInput)[] = [
  'previousClose',
  'settlement',
  'upstreamPercent',
  'upstreamChange',
  'status',
  'sessionId',
  'sessionStart',
  'sessionEnd',
  'adjustment',
  'referenceAdjustment',
  'referenceMode',
  'referenceAsOf',
  'referenceSessionId',
  'referenceProvider',
  'provider',
  'negativeConvention',
];

const mergeDailyChangeInput = (
  existing: DailyChangeInput | undefined,
  incoming: DailyChangeInput | undefined,
): DailyChangeInput | undefined => {
  if (!hasDailyChangeSessionMetadata(incoming)) return existing;
  if (!existing || !hasDailyChangeSessionMetadata(existing)) {
    return {
      ...incoming,
      ...(existing?.bid !== undefined ? { bid: existing.bid } : {}),
      ...(existing?.last !== undefined ? { last: existing.last } : {}),
    };
  }
  let next: DailyChangeInput | undefined;
  for (let i = 0; i < DAILY_CHANGE_METADATA_KEYS.length; i += 1) {
    const key = DAILY_CHANGE_METADATA_KEYS[i];
    if (existing[key] === undefined && incoming![key] !== undefined) {
      if (!next) next = { ...existing };
      (next as Record<string, unknown>)[key] = incoming![key];
    }
  }
  return next ?? existing;
};

/**
 * Merges session/reference metadata from a timestamp-less REST or catalogue
 * snapshot onto an existing live/timestamped quote without touching its live
 * bid, ask, spread, timestamp, or sourceTimestamp. Returns null if nothing changed.
 */
export const mergeTimestampLessSessionMetadata = (
  existingTick: Tick & Partial<AppTick>,
  incomingTick: Tick & Partial<AppTick>,
): (Tick & Partial<AppTick>) | null => {
  const anchoredIncoming: Tick & Partial<AppTick> = {
    ...incomingTick,
    timestamp: existingTick.timestamp,
    sourceTimestamp: existingTick.sourceTimestamp,
  };
  let next = retainSameQuoteDayDisplayFields(anchoredIncoming, existingTick);
  const nextDailyInput = mergeDailyChangeInput(next.dailyChangeInput, incomingTick.dailyChangeInput);
  if (nextDailyInput !== next.dailyChangeInput) {
    next = { ...next, dailyChangeInput: nextDailyInput };
  }
  if (next.digits === undefined && incomingTick.digits !== undefined) {
    next = { ...next, digits: incomingTick.digits };
  }
  if (next.lp === undefined && incomingTick.lp !== undefined) {
    next = { ...next, lp: incomingTick.lp };
  }
  return next === existingTick ? null : next;
};

const upsertInstrumentTickSnapshot = (instrument: MarketInstrument): void => {
  const quoteSeed = instrument.brokerSpecification
    ? normalizeTick(instrument.brokerSpecification, instrument.symbol)
    : null;
  if (!hasUsablePrice(instrument.bid) && !hasUsablePrice(instrument.ask) && !quoteSeed) return;

  const appState = useAppStore.getState();
  const normalizedSymbol = normalizeSymbol(instrument.symbol);
  const cachedTick = typeof window !== 'undefined' && window.rtxTickCache
    ? window.rtxTickCache.get(instrument.symbol) ?? (normalizedSymbol ? window.rtxTickCache.get(normalizedSymbol) : undefined)
    : undefined;
  const existingTick = resolveTickFromLookup(appState.ticks, appState.tickLookup, instrument.symbol) ?? cachedTick;
  const carriesSession = Boolean(quoteSeed && hasSessionSnapshotFields(quoteSeed));
  const hasExistingQuote = Boolean(
    existingTick && (existingTick.sourceTimestamp !== undefined || existingTick.bid > 0 || existingTick.ask > 0),
  );
  if (hasExistingQuote && !carriesSession) return;

  const bid = hasUsablePrice(instrument.bid) ? instrument.bid : (quoteSeed?.bid ?? instrument.ask ?? 0);
  const ask = hasUsablePrice(instrument.ask) ? instrument.ask : (quoteSeed?.ask ?? instrument.bid ?? 0);
  const incomingSourceTimestamp = quoteSeed?.sourceTimestamp ?? instrument.timestamp;
  const incomingSnapshot: Tick & Partial<AppTick> = {
    ...(quoteSeed ?? {}),
    symbol: instrument.symbol,
    bid,
    ask,
    spread: quoteSeed?.spread ?? instrument.spread ?? Math.max(0, ask - bid),
    timestamp: incomingSourceTimestamp ?? Date.now(),
    sourceTimestamp: incomingSourceTimestamp,
    ...(instrument.digits !== undefined ? { digits: instrument.digits } : {}),
  };

  if (existingTick && hasExistingQuote && incomingSourceTimestamp === undefined) {
    const merged = mergeTimestampLessSessionMetadata(existingTick, incomingSnapshot);
    if (merged) upsertTick(merged);
    return;
  }

  upsertTick(incomingSnapshot);
};

export const upsertInstrumentTickSnapshots = (instruments: MarketInstrument[]): void => {
  instruments.forEach(upsertInstrumentTickSnapshot);
};

export const MARKET_SYMBOLS_STALE_EVENT = 'rtx:market-symbols-stale';

interface MarketSymbolsStaleEventDetail {
  symbols: string[];
}


const collectErrorStrings = (value: unknown, strings: string[], visited: Set<object>): void => {
  if (typeof value === 'string') {
    strings.push(value);
    return;
  }
  if (!value || typeof value !== 'object' || visited.has(value)) return;

  visited.add(value);
  if (value instanceof Error) strings.push(value.message);

  const record = value as Record<string, unknown>;
  for (const key of ['message', 'detail', 'error', 'code', 'reason', 'symbol', 'symbols', 'data']) {
    const nested = record[key];
    if (Array.isArray(nested)) {
      nested.forEach((item) => collectErrorStrings(item, strings, visited));
    } else {
      collectErrorStrings(nested, strings, visited);
    }
  }
};

const REGEXP_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;
const SYMBOL_TOKEN_CHARACTER_CLASS = 'A-Z0-9._#:/+\\-';

const containsExactSymbolToken = (value: string, symbol: string): boolean => {
  const escapedSymbol = symbol.replace(REGEXP_SPECIAL_CHARACTERS, '\\$&');
  return new RegExp(
    `(^|[^${SYMBOL_TOKEN_CHARACTER_CLASS}])${escapedSymbol}(?=$|[^${SYMBOL_TOKEN_CHARACTER_CLASS}])`,
  ).test(value);
};

export const getStaleQuoteFailure = (
  error: unknown,
  requestedSymbols: readonly string[],
): StaleQuoteFailure => {
  const requested = uniqueSymbols([...requestedSymbols]);
  const strings: string[] = [];
  collectErrorStrings(error, strings, new Set<object>());
  const isStale = strings.some(isStaleQuoteErrorMessage);
  if (!isStale) return { isStale: false, symbols: [] };

  // Match symbols only in the strings that actually describe the stale
  // failure. Some error payloads echo the whole requested batch separately;
  // using those values would incorrectly evict healthy neighbours.
  const normalizedDetails = strings
    .filter(isStaleQuoteErrorMessage)
    .map((value) => value.toUpperCase());
  const matchedSymbols = requested.filter((symbol) =>
    normalizedDetails.some((value) => containsExactSymbolToken(value, symbol))
  );

  return {
    isStale: true,
    symbols: matchedSymbols.length > 0
      ? matchedSymbols
      : requested.length === 1
        ? requested
        : [],
  };
};

export const dispatchStaleMarketSymbols = (symbols: readonly string[]): void => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<MarketSymbolsStaleEventDetail>(MARKET_SYMBOLS_STALE_EVENT, {
    detail: { symbols: uniqueSymbols([...symbols]) },
  }));
};

export const extractInstrumentRows = (response: unknown): unknown[] => {
  const record = asQuoteRecord(response) ?? {};
  if (Array.isArray(response)) return response;
  if (Array.isArray(record.symbols)) return record.symbols;
  if (Array.isArray(record.instruments)) return record.instruments;
  if (Array.isArray(record.data)) return record.data;
  if (Array.isArray(record.result)) return record.result;
  return [];
};
