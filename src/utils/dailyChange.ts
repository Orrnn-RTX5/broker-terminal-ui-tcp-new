const DAILY_CHANGE_PERCENT_KEYS = [
  'dailyChangePct',
  'daily_change_pct',
  'dailyChange',
  'daily_change',
] as const;

const LAST_PRICE_KEYS = ['last', 'last_price', 'lastPrice'] as const;

const PREVIOUS_CLOSE_PRICE_KEYS = ['previous_close', 'previousClose'] as const;
const DAILY_CHANGE_PRICE_KEYS = ['daily_change_price', 'dailyChangePrice', 'daily_change_amount'] as const;

const CHART_PRICE_MODE_KEYS = ['chart_mode', 'chartMode'] as const;

const SETTLEMENT_PRICE_KEYS = [
  'settlement_price',
  'settlementPrice',
  'session_price_settlement',
  'sessionPriceSettlement',
  'price_settlement',
  'priceSettlement',
  'settlement',
  'clearing_price',
  'clearingPrice',
  'session_price_clearing',
  'sessionPriceClearing',
  'price_clearing',
  'priceClearing',
  'clearing',
] as const;

const DAILY_CHANGE_CONTEXT_ALIAS_GROUPS = [
  DAILY_CHANGE_PERCENT_KEYS,
  DAILY_CHANGE_PRICE_KEYS,
  LAST_PRICE_KEYS,
  SETTLEMENT_PRICE_KEYS,
  PREVIOUS_CLOSE_PRICE_KEYS,
  CHART_PRICE_MODE_KEYS,
  ['provider', 'quote_provider'],
  ['reference_provider'],
  ['session_id', 'trading_day'],
  ['session_start'], ['session_end'], ['reference_session_id'], ['reference_price_mode'], ['reference_as_of'],
  ['market_status', 'quote_status'], ['negative_reference_convention'], ['reference_price_adjustment'], ['price_adjustment'],
] as const;

const EMPTY_RECORD: Record<string, unknown> = Object.freeze({});

const PROVIDER_KEYS = ['provider', 'quote_provider'] as const;
const REFERENCE_PROVIDER_KEYS = ['reference_provider'] as const;
const SESSION_ID_KEYS = ['session_id', 'trading_day'] as const;
const REFERENCE_SESSION_ID_KEYS = ['reference_session_id'] as const;
const PRICE_ADJUSTMENT_KEYS = ['price_adjustment'] as const;
const REFERENCE_PRICE_ADJUSTMENT_KEYS = ['reference_price_adjustment'] as const;

const BID_MODE_NAMES = new Set([
  'bid',
  'bidprice',
  'bybid',
  'bybidprice',
  'chartmodebid',
  'symbolchartmodebid',
]);

const LAST_MODE_NAMES = new Set([
  'last',
  'lastprice',
  'bylast',
  'bylastprice',
  'chartmodelast',
  'symbolchartmodelast',
]);

const isNonZero = (value: number): boolean => value !== 0;
const isPositive = (value: number): boolean => value > 0;

const asRecord = (value: unknown): Record<string, unknown> | undefined => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
);

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;

  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
};

const readFirstFiniteAlias = (
  quote: Record<string, unknown>,
  keys: readonly string[],
  accept?: (value: number) => boolean,
): number | undefined => {
  for (let i = 0; i < keys.length; i += 1) {
    const numeric = toFiniteNumber(quote[keys[i]]);
    if (numeric !== undefined && (!accept || accept(numeric))) return numeric;
  }
  return undefined;
};

const hasOwnAlias = (
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): record is Record<string, unknown> => {
  if (!record) return false;
  for (let i = 0; i < keys.length; i += 1) {
    if (Object.prototype.hasOwnProperty.call(record, keys[i])) return true;
  }
  return false;
};

const hasSuppliedAlias = (
  record: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined) {
      return true;
    }
  }
  return false;
};

const findAliasOwner = (
  child: Record<string, unknown> | undefined,
  env0: Record<string, unknown> | undefined,
  ancestorEnvelopes: readonly unknown[],
  keys: readonly string[],
): Record<string, unknown> | undefined => {
  if (hasOwnAlias(child, keys)) return child;
  if (hasOwnAlias(env0, keys)) return env0;
  for (let i = 0; i < ancestorEnvelopes.length; i += 1) {
    const candidate = asRecord(ancestorEnvelopes[i]);
    if (hasOwnAlias(candidate, keys)) return candidate;
  }
  return undefined;
};

/**
 * Compose the Daily Change metadata carried by a normalized quote payload and
 * its transport envelope. Precedence is decided independently for each
 * semantic alias group: if the child owns any alias in a group, that complete
 * child group wins even when its value is null, unknown, or otherwise invalid.
 * This prevents an outer wrapper from silently overriding explicit child data.
 * Callers treat the returned context as read-only.
 */
export const composeDailyChangeQuoteContext = (
  payload: unknown,
  envelope?: unknown,
  ancestorEnvelopes: readonly unknown[] = [],
): Record<string, unknown> => {
  const child = asRecord(payload);
  const env0 = asRecord(envelope);
  if (!env0 && ancestorEnvelopes.length === 0) {
    return child ?? {};
  }

  const context: Record<string, unknown> = {};

  for (let g = 0; g < DAILY_CHANGE_CONTEXT_ALIAS_GROUPS.length; g += 1) {
    const keys = DAILY_CHANGE_CONTEXT_ALIAS_GROUPS[g];
    const source = findAliasOwner(child, env0, ancestorEnvelopes, keys);
    if (!source) continue;

    for (let k = 0; k < keys.length; k += 1) {
      const key = keys[k];
      if (Object.prototype.hasOwnProperty.call(source, key)) {
        context[key] = source[key];
      }
    }
  }

  return context;
};

export type DailyChangePriceMode = 'bid' | 'last';

const normalizeChartPriceMode = (value: unknown): DailyChangePriceMode | undefined => {
  const numeric = toFiniteNumber(value);
  if (numeric === 0) return 'bid';
  if (numeric === 1) return 'last';
  if (typeof value !== 'string') return undefined;

  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (BID_MODE_NAMES.has(normalized)) return 'bid';
  if (LAST_MODE_NAMES.has(normalized)) return 'last';
  return undefined;
};

/**
 * Read only an explicit broker chart-price mode. Missing/unknown metadata is
 * intentionally not inferred from the presence of a Last field: a sparse Bid
 * tick may carry Last as supplemental metadata.
 */
export const readDailyChangePriceMode = (payload: unknown): DailyChangePriceMode | undefined => {
  const quote = asRecord(payload);
  if (!quote) return undefined;
  for (const key of CHART_PRICE_MODE_KEYS) {
    const mode = normalizeChartPriceMode(quote[key]);
    if (mode) return mode;
  }
  return undefined;
};

/** Read a positive exchange Last price without treating a generic price as Last. */
export const readDailyChangeLastPrice = (payload: unknown): number | undefined => {
  const quote = asRecord(payload);
  return quote
    ? readFirstFiniteAlias(quote, LAST_PRICE_KEYS, isPositive)
    : undefined;
};

/** Read the first usable broker percentage alias in documented priority order. */
export const readDailyChangePercent = (payload: unknown): number | undefined => {
  const quote = asRecord(payload);
  return quote ? readFirstFiniteAlias(quote, DAILY_CHANGE_PERCENT_KEYS) : undefined;
};

/** Read a finite previous-session close from a composed Daily Change context. */
export const readDailyChangePreviousClose = (payload: unknown): number | undefined => {
  const quote = asRecord(payload);
  return quote ? readFirstFiniteAlias(quote, PREVIOUS_CLOSE_PRICE_KEYS) : undefined;
};

/**
 * Resolve broker Daily Change without substituting a different market measure.
 * A finite broker percentage wins. Otherwise the symbol's Bid/Last chart mode
 * selects the current price and a positive settlement/clearing price takes
 * precedence over the previous session close.
 */
export const resolveDailyChangePercent = (
  upstreamDailyChange: unknown,
  bid: number,
  previousClose: unknown,
  quoteContext?: unknown,
  registeredPriceMode?: DailyChangePriceMode,
): number | undefined => {
  const normalizedUpstreamValue = toFiniteNumber(upstreamDailyChange);
  if (normalizedUpstreamValue !== undefined) return normalizedUpstreamValue;

  const quote = asRecord(quoteContext);
  const currentPrice = (readDailyChangePriceMode(quote) ?? registeredPriceMode) === 'last'
    ? readDailyChangeLastPrice(quote)
    : (Number.isFinite(bid) && bid > 0 ? bid : undefined);
  if (currentPrice === undefined) return undefined;

  const settlementPrice = quote
    ? readFirstFiniteAlias(quote, SETTLEMENT_PRICE_KEYS, isPositive)
    : undefined;
  const normalizedPreviousClose = toFiniteNumber(previousClose);
  const baseline = settlementPrice
    ?? (normalizedPreviousClose !== undefined && normalizedPreviousClose > 0
      ? normalizedPreviousClose
      : undefined);
  if (baseline === undefined) {
    return undefined;
  }

  return calculateDailyChange(currentPrice, baseline).percent;
};

export interface DailyChangeValues { change?: number; percent?: number }

/** Full precision arithmetic. Zero and negative references are explicit cases. */
export const calculateDailyChange = (
  price: unknown,
  reference: unknown,
  negativeConvention?: 'signed' | 'absolute',
): DailyChangeValues => {
  const p = toFiniteNumber(price);
  const r = toFiniteNumber(reference);
  if (p === undefined || r === undefined) return {};
  const change = p - r;
  const denominator = r < 0 && negativeConvention === 'absolute' ? Math.abs(r) : r;
  const percent = r === 0 || (r < 0 && !negativeConvention)
    ? undefined : change / denominator * 100;
  return {
    change: Number.isFinite(change) ? change : undefined,
    percent: percent !== undefined && Number.isFinite(percent) ? percent : undefined,
  };
};

/** Round only at the presentation boundary; a rounded zero has no sign. */
export const formatDailyChange = (value: unknown, digits = 2, percent = false): string => {
  const numeric = toFiniteNumber(value);
  if (numeric === undefined) return '—';
  const precision = Number.isInteger(digits) ? Math.max(0, Math.min(12, digits)) : 2;
  const rounded = Number(numeric.toFixed(precision));
  return `${rounded > 0 ? '+' : ''}${(rounded === 0 ? 0 : rounded).toFixed(precision)}${percent ? '%' : ''}`;
};

export interface DailyChangeInput {
  bid?: number;
  last?: number;
  mode?: DailyChangePriceMode | null;
  previousClose?: number | null;
  settlement?: number | null;
  upstreamPercent?: number | null;
  upstreamChange?: number | null;
  provider?: string;
  referenceProvider?: string;
  sessionId?: string;
  referenceSessionId?: string;
  sessionStart?: number;
  sessionEnd?: number;
  referenceMode?: DailyChangePriceMode;
  referenceAsOf?: number;
  adjustment?: string;
  referenceAdjustment?: string;
  negativeConvention?: 'signed' | 'absolute';
  status?: 'live' | 'delayed' | 'stale' | 'disconnected' | 'closed';
}

const readText = (record: Record<string, unknown>, keys: readonly string[]): string | undefined => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
};
const readTime = (value: unknown): number | undefined => {
  const numeric = toFiniteNumber(value);
  if (numeric !== undefined) return numeric > 0 ? (numeric < 1e12 ? numeric * 1000 : numeric) : undefined;
  if (typeof value !== 'string') return undefined;
  // A timezone offset is required; device-local interpretation is forbidden.
  if (!/(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
};

/** Preserve sparse field ownership, including explicit invalidation by null. */
export const readDailyChangeInput = (payload: unknown, mode?: DailyChangePriceMode): DailyChangeInput => {
  const quote = asRecord(payload) ?? EMPTY_RECORD;
  const result: DailyChangeInput = {
    bid: toFiniteNumber(quote.bid),
    last: readFirstFiniteAlias(quote, LAST_PRICE_KEYS),
    mode: hasOwnAlias(quote, CHART_PRICE_MODE_KEYS) ? readDailyChangePriceMode(quote) ?? null : mode,
    provider: readText(quote, PROVIDER_KEYS),
    referenceProvider: readText(quote, REFERENCE_PROVIDER_KEYS),
    sessionId: readText(quote, SESSION_ID_KEYS),
    referenceSessionId: readText(quote, REFERENCE_SESSION_ID_KEYS),
    sessionStart: readTime(quote.session_start),
    sessionEnd: readTime(quote.session_end),
    referenceMode: normalizeChartPriceMode(quote.reference_price_mode),
    referenceAsOf: readTime(quote.reference_as_of),
    adjustment: readText(quote, PRICE_ADJUSTMENT_KEYS),
    referenceAdjustment: readText(quote, REFERENCE_PRICE_ADJUSTMENT_KEYS),
  };
  if (hasSuppliedAlias(quote, PREVIOUS_CLOSE_PRICE_KEYS)) result.previousClose = readFirstFiniteAlias(quote, PREVIOUS_CLOSE_PRICE_KEYS) ?? null;
  if (hasSuppliedAlias(quote, SETTLEMENT_PRICE_KEYS)) {
    // MT5 settlement must be nonzero. Zero means no settlement is applicable.
    result.settlement = readFirstFiniteAlias(quote, SETTLEMENT_PRICE_KEYS, isNonZero) ?? null;
  }
  if (hasSuppliedAlias(quote, DAILY_CHANGE_PERCENT_KEYS)) result.upstreamPercent = readDailyChangePercent(quote) ?? null;
  if (hasSuppliedAlias(quote, DAILY_CHANGE_PRICE_KEYS)) result.upstreamChange = readFirstFiniteAlias(quote, DAILY_CHANGE_PRICE_KEYS) ?? null;
  const convention = quote.negative_reference_convention;
  if (convention === 'signed' || convention === 'absolute') result.negativeConvention = convention;
  const status = quote.quote_status ?? quote.market_status;
  if (status === 'live' || status === 'delayed' || status === 'stale' || status === 'disconnected' || status === 'closed') result.status = status;
  return result;
};

/** Explicit TradingView adapter. `lp` is a trade price; rch/rchp are separate. */
export const readTradingViewDailyChangeInput = (payload: unknown): DailyChangeInput => {
  const quote = asRecord(payload) ?? {};
  return readDailyChangeInput({
    ...quote, chart_mode: 'last', last: quote.lp,
    daily_change_price: quote.ch, daily_change_pct: quote.chp,
    previous_close: quote.prev_close_price,
  });
};

export const toTradingViewDailyChangeValues = (values: DailyChangeValues, last?: number, previousClose?: number) => ({
  ch: values.change, chp: values.percent, lp: last, prev_close_price: previousClose,
});
