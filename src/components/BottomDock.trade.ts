import { formatAccountAmount, resolveAccountCurrencyDigits } from '../utils/accountCurrency';
import { getExposureContractSize } from './BottomDock.exposure';
import { readBackendNumber } from '../services/backendAccountMetrics';
import {
  accountMetricAvailable,
  accountMetricNumber,
  type AccountMetric,
  HELD_ACCOUNT_FIELDS,
  HELD_FIELD_BIT,
  type HeldAccountMetrics,
} from '../services/accountMetrics';
import type { Account } from '../store/useAppStore';

export interface TradeProfitInput {
  symbol?: string;
  side?: string;
  volume?: number | string;
  quantity?: number | string;
  profit?: unknown;
  unrealizedPnL?: unknown;
  unrealized_pl?: unknown;
  margin?: unknown;
  used_margin?: unknown;
  margin_available?: boolean;
  hasBackendMargin?: boolean;
  hasBackendProfit?: boolean;
  hasBackendCurrentPrice?: boolean;
  openPrice?: number | string;
  open_price?: number | string;
  price_open?: number | string;
  currentPrice?: number | string;
  current_price?: number | string;
  price_current?: number | string;
  contractSize?: number | string;
  contract_size?: number | string;
  // Group lot divisor (cent groups = 100): effective lots = volume / lot_divisor, as the engine computes P/L.
  lot_divisor?: number | string;
  lotDivisor?: number | string;
  currency_profit?: string;
  profitCurrency?: string;
  swap?: unknown;
  storage?: unknown;
  commission?: unknown;
}

export type TradeProfitSource = 'backend' | 'missing';

export interface TradeProfitResolution {
  value: number | null;
  source: TradeProfitSource;
  warnings: string[];
}

export interface TradeAccountMetricInput {
  balance?: unknown;
  equity?: unknown;
  margin?: unknown;
  freeMargin?: unknown;
  free_margin?: unknown;
  margin_free?: unknown;
  margin_available?: unknown;
  marginLevel?: unknown;
  margin_level?: unknown;
  unrealizedPL?: unknown;
  floating_pnl?: unknown;
  floating?: unknown;
  profit?: unknown;
  unrealized_pl?: unknown;
  credit?: unknown;
  bonus?: unknown;
  hasBackendBalance?: boolean;
  hasBackendEquity?: boolean;
  hasBackendMargin?: boolean;
  hasBackendFreeMargin?: boolean;
  hasBackendMarginLevel?: boolean;
  hasBackendCredit?: boolean;
  // The two merged branches spell the floating-P/L provenance flag differently.
  // `hasBackendFloatingPnL` (written by services/accountMetrics.normalizeAccountMetrics)
  // is authoritative for live accounts; `hasBackendUnrealizedPL` (written by
  // services/backendAccountMetrics.normalizeBackendAccount) is retained as a legacy
  // spelling. Both stay declared - see resolveTradeAccountMetrics for the precedence.
  hasBackendFloatingPnL?: boolean;
  hasBackendUnrealizedPL?: boolean;
  // Broker-scoped metrics envelope metadata; drives the staleness gate below.
  metricsStatus?: string;
  metricUpdatedAt?: Account['metricUpdatedAt'];
  // Set by the metrics normalizer when the backend said margin cannot be valued (available:false).
  metricsMarginUnavailable?: boolean;
  // The server's last valid figures per field (written by the normalizer). Read by applyHeldAccountDisplay only.
  heldMetrics?: HeldAccountMetrics;
  metricsCarriedFields?: number;
  metricsUnavailableFields?: number;
  currency?: string;
  currencyConfirmed?: boolean;
  currencyDigits?: number;
  metricsQuoteSequence?: number;
}

/**
 * `backend` — the value came straight from the trading backend and is displayed verbatim.
 * `unavailable` — the backend did not send the value. The terminal does NOT substitute a
 * locally computed number; callers must render an explicit "no value" placeholder.
 */
export type TradeAccountMetricSource = 'backend' | 'live' | 'unavailable';

export interface TradeAccountMetricResolution {
  balance: number | null;
  credit: number | null;
  /** Backend equity, or null when the backend did not supply it. */
  equity: number | null;
  margin: number | null;
  /** Backend free margin, or null when the backend did not supply it. */
  freeMargin: number | null;
  /** Backend margin level, or null when the backend did not supply it. */
  marginLevel: number | null;
  /**
   * Backend floating P/L. `floatingPnL` and `unrealizedPL` always carry the same
   * value; both names are exposed so callers from either merged branch resolve.
   */
  floatingPnL: number | null;
  unrealizedPL: number | null;
  equitySource: TradeAccountMetricSource;
  freeMarginSource: TradeAccountMetricSource;
  marginLevelSource: TradeAccountMetricSource;
  warnings: string[];
  /** True when the backend said margin cannot be valued; position margin must not stand in for it. */
  marginUnavailable?: boolean;
  envelopeStale?: boolean;
  staleFields?: number;
  unavailableFields?: number;
}

/** Decode a backend number/Money.amount without deriving or rounding its value. */
export const toBackendFinancialNumber = (value: unknown): number | null => readBackendNumber(value) ?? null;

// Module scope: no per-call allocation on the account paths.
const HELD_METRICS_STATUSES: ReadonlySet<string> = new Set(['stale', 'unavailable', 'invalid']);

const toFiniteNumber = (value: unknown, fallback = 0): number => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};

const getExplicitContractSize = (position: TradeProfitInput): number | null => (
  toBackendFinancialNumber(position.contractSize ?? position.contract_size)
);

/** The only source of live position profit. Never a local reconstruction. */
export const readBackendPositionProfit = (position: TradeProfitInput): number | null => {
  if (position.hasBackendProfit === false) return null;
  return toBackendFinancialNumber(position.profit ?? position.unrealizedPnL ?? position.unrealized_pl);
};

/** Backend-computed per-position margin requirement from GET /positions or positions WS. */
export const readBackendPositionMargin = (position: TradeProfitInput): number | null => {
  if (position.hasBackendMargin === false || position.margin_available === false) return null;
  const raw = toBackendFinancialNumber(position.margin ?? position.used_margin);
  return raw !== null && raw >= 0 ? raw : null;
};

/**
 * Account metrics are BACKEND-AUTHORITATIVE.
 *
 * Resolve the published figures. The dock may project equity and its dependent metrics
 * between verified quote batches. Order checks and account frames use the published figures.
 *
 * When the backend omits a metric it is reported as `null` / `'unavailable'` so the UI can
 * render an explicit placeholder instead of a misleading zero.
 *
 * Availability applies to every metric: a value is only usable when the backend actually
 * supplied it (`hasBackend*` provenance) AND the snapshot carrying it is not marked
 * stale/unavailable/invalid (`metricsStatus`). Age alone does not hide a value: the backend
 * only republishes account metrics when something changes, so a quiet account (for example
 * one with no open positions) keeps its last published figures, as MT5 does. Open-position
 * figures may be projected by the dock between publications. Session changes clear the account.
 */
export const resolveTradeAccountMetrics = (
  account: TradeAccountMetricInput | null | undefined,
  now = Date.now(),
): TradeAccountMetricResolution => {
  // Resolve aliases first, then apply the provenance + staleness gate to the
  // normalized value so raw (not yet normalized) payloads behave too.
  const read = (key: AccountMetric, value: unknown, supplied?: boolean): number | null => (
    supplied === false
      || !accountMetricAvailable({ ...account, [key]: value } as Partial<Account>, key, now, Number.POSITIVE_INFINITY)
      ? null
      : accountMetricNumber(value)
  );

  // Floating-P/L provenance precedence. `hasBackendFloatingPnL` is authoritative: the
  // surviving normalizer (accountMetrics.normalizeAccountMetrics, used by the account
  // socket, the gateway and the toolbox paths) is the only producer of live accounts and
  // it writes that flag, and it is also the flag `accountMetricAvailable` gates on. An
  // explicit `false` from the legacy `hasBackendUnrealizedPL` spelling still suppresses
  // the metric, so payloads and fixtures normalized by backendAccountMetrics stay
  // unavailable - but a legacy flag can never override an authoritative `true`.
  const floatingPnLSupplied = account?.hasBackendFloatingPnL
    ?? (account?.hasBackendUnrealizedPL === false ? false : undefined);

  const balance = read('balance', account?.balance, account?.hasBackendBalance);
  const credit = read('credit', account?.credit ?? account?.bonus, account?.hasBackendCredit);
  const equity = read('equity', account?.equity, account?.hasBackendEquity);
  // Margin, free margin and margin level are read through the freshness gate, so a stale, invalid or
  // unavailable envelope reads them as unavailable here. The footer holds the server's last valid figures
  // beside them (applyHeldAccountDisplay). A figure the backend never supplied is unavailable, and no local
  // figure ever stands in for it. A negative used margin is not a reportable requirement.
  const marginSupplied = account?.metricsMarginUnavailable === true ? false : account?.hasBackendMargin;
  const rawMargin = read('margin', account?.margin, marginSupplied);
  const margin = rawMargin !== null && rawMargin >= 0 ? rawMargin : null;
  const freeMargin = read(
    'freeMargin',
    account?.freeMargin ?? account?.free_margin ?? account?.margin_free ?? account?.margin_available,
    account?.metricsMarginUnavailable === true ? false : account?.hasBackendFreeMargin,
  );
  // MT5 shows no margin level without margin: a 0 margin, or a server level sent with it, is unavailable.
  const serverMarginLevel = read(
    'marginLevel',
    account?.marginLevel ?? account?.margin_level,
    account?.metricsMarginUnavailable === true ? false : account?.hasBackendMarginLevel,
  );
  // A margin of 0 has no margin level. An unsupplied margin leaves the server's level as reported.
  const marginLevel = margin !== null && margin <= 0 ? null : serverMarginLevel;
  const unrealizedPL = read(
    'unrealizedPL',
    account?.unrealizedPL ?? account?.floating_pnl ?? account?.floating ?? account?.profit ?? account?.unrealized_pl,
    floatingPnLSupplied,
  );

  const warnings: string[] = [];
  if (equity === null) {
    warnings.push('missing_backend_equity');
  }
  if (freeMargin === null) {
    warnings.push('missing_backend_free_margin');
  }
  if (marginLevel === null) {
    warnings.push('missing_backend_margin_level');
  }

  return {
    balance,
    credit,
    equity,
    margin,
    freeMargin,
    marginLevel,
    floatingPnL: unrealizedPL,
    unrealizedPL,
    equitySource: equity === null ? 'unavailable' : 'backend',
    freeMarginSource: freeMargin === null ? 'unavailable' : 'backend',
    marginLevelSource: marginLevel === null ? 'unavailable' : 'backend',
    warnings,
    marginUnavailable: account?.metricsMarginUnavailable === true,
  };
};

/** Resolve the displayed server figures independently of the values used by order validation. */
export const applyHeldAccountDisplay = (
  metrics: TradeAccountMetricResolution,
  account: TradeAccountMetricInput | null | undefined,
): TradeAccountMetricResolution => {
  const envelopeStale = account?.metricsMarginUnavailable !== true && HELD_METRICS_STATUSES.has(account?.metricsStatus ?? '');
  const marginUnavailable = account?.metricsMarginUnavailable === true;
  const held = account?.heldMetrics;
  const unavailableFields = account?.metricsUnavailableFields;
  if (!envelopeStale && !marginUnavailable && !held && !unavailableFields) return metrics;

  const display = { ...metrics, envelopeStale, staleFields: 0, unavailableFields };
  for (const field of HELD_ACCOUNT_FIELDS) {
    const carried = ((account?.metricsCarriedFields ?? 0) & HELD_FIELD_BIT[field]) !== 0;
    const stale = envelopeStale
      || (marginUnavailable && (field === 'margin' || field === 'freeMargin' || field === 'marginLevel'))
      || (!carried && metrics[field] === null && held?.[field] !== undefined
        && (field !== 'marginLevel' || metrics.margin !== 0));
    if (stale) {
      display[field] = held?.[field] ?? null;
      display.staleFields |= HELD_FIELD_BIT[field];
    } else if (carried && metrics[field] === null) {
      display[field] = held?.[field] ?? null;
    }
  }
  if (display.margin === 0) display.marginLevel = null;
  display.equitySource = display.equity === null ? 'unavailable' : 'backend';
  display.freeMarginSource = display.freeMargin === null ? 'unavailable' : 'backend';
  display.marginLevelSource = display.marginLevel === null ? 'unavailable' : 'backend';
  display.warnings = metrics.warnings.filter((warning) => !(
    (warning === 'missing_backend_equity' && display.equity !== null)
    || (warning === 'missing_backend_free_margin' && display.freeMargin !== null)
    || (warning === 'missing_backend_margin_level' && display.marginLevel !== null)
  ));
  display.floatingPnL = display.unrealizedPL;
  return display;
};

export const isAccountMetricUnavailable = (
  metrics: TradeAccountMetricResolution, field: keyof HeldAccountMetrics,
): boolean => ((metrics.unavailableFields ?? 0) & HELD_FIELD_BIT[field]) !== 0;

export const isAccountMetricStale = (
  metrics: TradeAccountMetricResolution, field: keyof HeldAccountMetrics,
): boolean => ((metrics.staleFields ?? 0) & HELD_FIELD_BIT[field]) !== 0;

const accountDisplayCache = new WeakMap<TradeAccountMetricInput, TradeAccountMetricResolution>();
const emptyAccountDisplay = resolveTradeAccountMetrics(null);

export function resolveAccountDisplay(account: TradeAccountMetricInput | null | undefined): TradeAccountMetricResolution {
  if (!account) return emptyAccountDisplay;
  const cached = accountDisplayCache.get(account);
  if (cached) return cached;
  const display = applyHeldAccountDisplay(resolveTradeAccountMetrics(account), account);
  accountDisplayCache.set(account, display);
  return display;
}

export function sameAccountDisplay(a: Account | null, b: Account | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const left = resolveAccountDisplay(a);
  const right = resolveAccountDisplay(b);
  return a.metricsScope === b.metricsScope && a.currency === b.currency && a.currencyDigits === b.currencyDigits
    && a.metricsStatus === b.metricsStatus && a.marketClosed === b.marketClosed
    && Boolean(left.envelopeStale) === Boolean(right.envelopeStale) && (left.staleFields ?? 0) === (right.staleFields ?? 0)
    && left.unavailableFields === right.unavailableFields && left.marginUnavailable === right.marginUnavailable && left.floatingPnL === right.floatingPnL
    && HELD_ACCOUNT_FIELDS.every(field => left[field] === right[field]);
}

export const calculateLivePositionProfit = (
  position: TradeProfitInput,
  options: { requireExplicitContractSize?: boolean } = {}
): number | null => {
  const openPrice = toFiniteNumber(
    position.price_open ?? position.open_price ?? position.openPrice,
    0
  );
  const currentPrice = toFiniteNumber(
    position.price_current ?? position.current_price ?? position.currentPrice,
    0
  );
  const volume = Math.abs(toFiniteNumber(position.volume ?? position.quantity, 0));

  if (openPrice <= 0 || currentPrice <= 0 || volume <= 0) return null;

  const explicitContractSize = getExplicitContractSize(position);
  if (options.requireExplicitContractSize && (!explicitContractSize || explicitContractSize <= 0)) {
    return null;
  }

  const direction = String(position.side ?? '').toUpperCase() === 'SELL' ? -1 : 1;
  // Broker contract size only (row, then catalog); unknown -> no local
  // reconstruction (the backend value is shown verbatim).
  const contractSize = explicitContractSize ?? getExposureContractSize(position);
  if (contractSize === null || !(contractSize > 0)) return null;
  const lotDivisorRaw = toFiniteNumber(position.lot_divisor ?? position.lotDivisor, 1);
  const lotDivisor = lotDivisorRaw > 0 ? lotDivisorRaw : 1;
  const profit = ((currentPrice - openPrice) * direction * volume * contractSize) / lotDivisor;

  return Number.isFinite(profit) ? profit : null;
};

// Backend profit arrives rounded to cents, which hides most price ticks on small
// lots. Half a cent plus float noise is the widest rounding gap we accept.
const BACKEND_PROFIT_ROUNDING_TOLERANCE = 0.005 + 1e-9;

/**
 * The trading server owns contract, currency-conversion, commission and profit rules.
 * The unrounded price x volume x contract-size profit is shown only when it rounds to
 * the backend value, i.e. when it provably follows the backend's own rules; any other
 * case (currency conversion, unknown contract size) shows the backend value verbatim.
 */
export const resolveTradeProfit = (position: TradeProfitInput): TradeProfitResolution => {
  const backend = readBackendPositionProfit(position);
  if (backend === null) {
    return { value: null, source: 'missing', warnings: ['missing_backend_profit'] };
  }
  const precise = position.hasBackendCurrentPrice === false
    ? null
    : calculateLivePositionProfit(position);
  const value = precise !== null && Math.abs(precise - backend) <= BACKEND_PROFIT_ROUNDING_TOLERANCE
    ? precise
    : backend;
  return {
    value,
    source: 'backend',
    warnings: [],
  };
};

/**
 * Open-position P/L rendered at the account currency's canonical precision.
 * Delegates to the same formatter as the balance bar so P&L and balances can
 * never disagree about decimals for the same account.
 */
export const formatPositionProfit = (value: number, currencyDigits: number): string =>
  formatAccountAmount(value, currencyDigits);

export const resolvePositionProfitDigits = (account: unknown): number => (
  resolveAccountCurrencyDigits(account)
);
