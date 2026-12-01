import { readBackendNumber } from '../services/backendAccountMetrics';
import { accountMetricNumber } from '../services/accountMetrics';
import { readRegisteredSymbolContractSpec } from '../services/dailyChangePriceModeRegistry';
import { useAppStore } from '../store/useAppStore';
import { useMarketDataStore } from '../store/useMarketDataStore';
import { getLiveQuoteForNormalizedSymbol, type LiveQuote } from '../services/liveQuotes';

export interface ExposurePositionInput {
  symbol?: string | null;
  side?: string | null;
  volume?: number | string | null;
  quantity?: number | string | null;
  currentPrice?: number | string | null;
  current_price?: number | string | null;
  price_current?: number | string | null;
  openPrice?: number | string | null;
  open_price?: number | string | null;
  price_open?: number | string | null;
  hasBackendCurrentPrice?: boolean;
  contractSize?: number | string | null;
  contract_size?: number | string | null;
}

export interface ExposureAccountInput {
  balance?: number | string | null;
  equity?: number | string | null;
  margin?: number | string | null;
  hasBackendMargin?: boolean;
  freeMargin?: number | string | null;
  free_margin?: number | string | null;
  marginLevel?: number | string | null;
  margin_level?: number | string | null;
  leverage?: number | string | null;
  currency?: string | null;
  /** false when the backend could not value free margin; the stored figure is then not real. */
  hasBackendFreeMargin?: boolean;
  /** 'unavailable' when the account is not valued (invalid event or margin cannot be valued). */
  metricsStatus?: string;
  /** true when the backend said margin cannot be valued (available:false). */
  metricsMarginUnavailable?: boolean;
  /**
   * Footer display only (ExposureTab): the balance, equity and free margin passed in are the held
   * figures of a stale envelope. Treated as not valued, so the cash leg takes the held free margin or a
   * placeholder. Never set on the stored account, so order validation never sees it.
   */
  envelopeStale?: boolean | null;
}

export interface ExposureRow {
  asset: string;
  isCash?: boolean;
  volume: number;
  rate: number;
  value: number | null;
  longValue: number;
  shortValue: number;
  graphPercent: number;
  color: string;
}

export interface ExposurePieSegment {
  asset: string;
  value: number;
  percent: number;
  color: string;
  startAngle: number;
  endAngle: number;
}

export interface ExposureSummary {
  rows: ExposureRow[];
  longSegments: ExposurePieSegment[];
  totalLongValue: number;
  totalShortValue: number;
  maxAbsValue: number;
  accountCurrency: string;
  /** false when free margin is unavailable: the account-currency (cash) leg is not sized. */
  freeMarginAvailable: boolean;
  cashValue: number | null;
  hasMarginAllocation: boolean;
}

export function getExposureGraphPercent(row: ExposureRow, maxAbsValue: number): number {
  return row.value === null || (row.isCash && row.value < 0) ? 0
    : Math.min(100, Math.max(2, (Math.abs(row.value) / maxAbsValue) * 100));
}

const KNOWN_ASSETS = [
  'USDT',
  'USDC',
  'BTC',
  'ETH',
  'XAU',
  'XAG',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CHF',
  'CAD',
  'AUD',
  'NZD',
] as const;

const FIAT_ASSETS = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD']);

const ASSET_COLORS = [
  '#2f3cff',
  '#ff3344',
  '#f4c542',
  '#00a67d',
  '#8b5cf6',
  '#22b8cf',
  '#f97316',
  '#94a3b8',
];

const toFiniteNumber = (value: unknown, fallback = 0): number => {
  const next = Number(value);
  return Number.isFinite(next) ? next : fallback;
};

const normalizeAsset = (value: unknown, fallback = 'USD'): string => {
  const next = String(value ?? '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return next || fallback;
};

export const parseExposureSymbol = (symbol: unknown): { base: string; quote: string } | null => {
  const normalized = normalizeAsset(symbol, '');
  if (!normalized) return null;

  for (const base of KNOWN_ASSETS) {
    if (!normalized.startsWith(base)) continue;
    const remainder = normalized.slice(base.length);
    for (const quote of KNOWN_ASSETS) {
      if (remainder.startsWith(quote)) {
        return { base, quote };
      }
    }
  }

  if (normalized.length >= 6) {
    return { base: normalized.slice(0, 3), quote: normalized.slice(3, 6) };
  }

  return null;
};

interface StoreExposureSymbol {
  symbol?: unknown;
  name?: unknown;
  contractSize?: unknown;
  contract_size?: unknown;
  specification?: {
    contractSize?: unknown;
    contract_size?: unknown;
  } | null;
}

const EMPTY_STORE_SYMBOLS: readonly StoreExposureSymbol[] = [];

const readStoreSymbolList = (
  state: unknown,
  key: 'symbols' | 'instruments'
): readonly StoreExposureSymbol[] | undefined => {
  if (typeof state !== 'object' || state === null) return undefined;
  const candidate = (state as { readonly symbols?: unknown; readonly instruments?: unknown })[key];
  return Array.isArray(candidate) ? (candidate as readonly StoreExposureSymbol[]) : undefined;
};

/**
 * Broker contract size only: the position row's own field, then the scoped
 * instrument catalog. Null when neither publishes one (TERM-DIGITS-WL: never a
 * symbol-name table such as XAU=100 / FX=100000).
 */
export const getExposureContractSize = (position: ExposurePositionInput): number | null => {
  const explicit = toFiniteNumber(position.contractSize ?? position.contract_size, 0);
  if (explicit > 0) return explicit;
  const registered = readRegisteredSymbolContractSpec(position.symbol).contractSize;
  if (registered && registered > 0) return registered;
  const sym = normalizeAsset(position.symbol, '');
  if (sym) {
    const appSymbols = readStoreSymbolList(useAppStore.getState(), 'symbols');
    const marketInstruments = readStoreSymbolList(useMarketDataStore.getState(), 'instruments');
    const list = appSymbols && appSymbols.length > 0
      ? appSymbols
      : marketInstruments ?? EMPTY_STORE_SYMBOLS;
    const storeSym = list.find(
      (s: StoreExposureSymbol) => normalizeAsset(s?.symbol ?? s?.name, '') === sym
    );
    const storeContractSize = toFiniteNumber(
      storeSym?.contractSize ?? storeSym?.contract_size ?? storeSym?.specification?.contractSize ?? storeSym?.specification?.contract_size,
      0
    );
    if (storeContractSize > 0) return storeContractSize;
  }
  return null;
};

interface ExposureMark {
  units: number;
  notional: number;
  rate: number;
  index: number;
}

interface ExposureLeg {
  asset: number;
  quoteIndex: number;
  sell: boolean;
  units: number;
  server: ExposureMark;
  fallback: ExposureMark;
  lastIndex: number;
}

interface ExposureBook {
  assets: string[];
  legs: ExposureLeg[];
  symbols: string[];
  quotes: (LiveQuote | undefined)[];
  markOrder: number[];
  server?: { margin: number | null; summary: ExposureSummary };
  live?: { margin: number | null; summary: ExposureSummary };
  marksChanged: boolean;
}

const exposureBooks = new WeakMap<readonly ExposurePositionInput[], ExposureBook>();

function addServerMark(mark: ExposureMark, rate: number, units: number, index: number) {
  if (rate <= 0) return;
  mark.units += units;
  mark.notional += units * rate;
  mark.rate = rate;
  mark.index = index;
}

function getExposureBook(positions: readonly ExposurePositionInput[]): ExposureBook {
  const cached = exposureBooks.get(positions);
  if (cached) return cached;
  const assets = new Map<string, number>();
  const symbols = new Map<string, number>();
  const bySide = new Map<string, ExposureLeg>();
  let cacheable = true;
  for (let i = 0; i < positions.length; i++) {
    const position = positions[i];
    const parsed = parseExposureSymbol(position.symbol);
    const lots = Math.abs(toFiniteNumber(position.volume ?? position.quantity));
    if (!parsed || lots <= 0) continue;
    const explicit = toFiniteNumber(position.contractSize ?? position.contract_size);
    if (explicit <= 0) cacheable = false;
    const contract = explicit > 0 ? explicit : getExposureContractSize(position);
    if (contract === null) continue;
    const units = lots * contract;
    const current = position.price_current ?? position.current_price ?? position.currentPrice;
    const currentMark = toFiniteNumber(current);
    const mark = currentMark > 0 ? currentMark : toFiniteNumber(position.price_open ?? position.open_price ?? position.openPrice);
    const reported = position.hasBackendCurrentPrice === false ? undefined : readBackendNumber(current);
    const fallback = reported !== undefined && reported > 0 ? reported : mark;
    const symbol = String(position.symbol ?? '').trim().toUpperCase();
    const sell = String(position.side ?? '').toUpperCase() === 'SELL';
    const key = symbol + (sell ? ':SELL' : ':BUY');
    let leg = bySide.get(key);
    if (!leg) {
      const asset = assets.get(parsed.base) ?? assets.size;
      const quoteIndex = symbols.get(symbol) ?? symbols.size;
      assets.set(parsed.base, asset);
      symbols.set(symbol, quoteIndex);
      const emptyMark = { units: 0, notional: 0, rate: 0, index: -1 };
      leg = { asset, quoteIndex, sell, units: 0, server: emptyMark, fallback: { ...emptyMark }, lastIndex: i };
      bySide.set(key, leg);
    }
    leg.units += units;
    leg.lastIndex = i;
    addServerMark(leg.server, mark, units, i);
    addServerMark(leg.fallback, fallback, units, i);
  }
  const book = {
    assets: Array.from(assets.keys()), symbols: Array.from(symbols.keys()), legs: Array.from(bySide.values()),
    quotes: new Array<LiveQuote | undefined>(symbols.size), markOrder: new Array<number>(assets.size), marksChanged: true,
  };
  if (cacheable) exposureBooks.set(positions, book);
  return book;
}

const getColorForAsset = (asset: string, index: number): string => {
  if (asset === 'USD') return '#2f3cff';
  if (asset === 'XAU' || asset === 'XAG') return '#ff3344';
  if (asset === 'GBP') return '#f4c542';
  if (asset === 'EUR') return '#22b8cf';
  return ASSET_COLORS[index % ASSET_COLORS.length];
};

const createEmptyExposureRow = (asset: string, color: string): ExposureRow => ({
  asset,
  volume: 0,
  rate: 1,
  value: 0,
  longValue: 0,
  shortValue: 0,
  graphPercent: 0,
  color,
});

export const buildExposureSummary = (
  positions: readonly ExposurePositionInput[],
  account?: ExposureAccountInput | null
): ExposureSummary => buildExposureSummaryForMetrics(
  positions,
  account?.currency,
  account?.hasBackendMargin === false ? null : accountMetricNumber(account?.margin),
  account?.hasBackendFreeMargin === false ? null : accountMetricNumber(account?.freeMargin ?? account?.free_margin),
);

export const buildExposureSummaryForMetrics = (
  positions: readonly ExposurePositionInput[],
  currency: string | null | undefined,
  margin: number | null,
  freeMargin: number | null,
  serverMarksOnly = false,
): ExposureSummary => {
  const accountCurrency = normalizeAsset(currency, 'USD');
  const book = getExposureBook(positions);
  const { assets, legs, symbols, quotes, markOrder } = book;
  if (!serverMarksOnly) {
    for (let i = 0; i < symbols.length; i++) {
      const quote = getLiveQuoteForNormalizedSymbol(symbols[i]);
      const previous = quotes[i];
      if (previous?.bid !== quote?.bid || previous?.ask !== quote?.ask) book.marksChanged = true;
      quotes[i] = quote;
    }
  }
  const cached = serverMarksOnly ? book.server : book.live;
  const usedMargin = margin !== null && margin > 0 ? margin : null;
  if (cached && (serverMarksOnly || !book.marksChanged) && cached.summary.accountCurrency === accountCurrency
    && cached.summary.cashValue === freeMargin && cached.margin === usedMargin) return cached.summary;

  const assetRows = new Array<ExposureRow | undefined>(assets.length);
  let totalNotionalValue = 0;
  for (const leg of legs) {
    const quote = serverMarksOnly ? undefined : quotes[leg.quoteIndex];
    const price = leg.sell ? quote?.ask : quote?.bid;
    const live = price !== undefined && price > 0 && Number.isFinite(price);
    const mark = serverMarksOnly ? leg.server : leg.fallback;
    const units = live ? leg.units : mark.units;
    if (units <= 0) continue;
    const rate = live ? price : mark.rate;
    const markIndex = live ? leg.lastIndex : mark.index;
    const notional = live ? units * rate : mark.notional;
    totalNotionalValue += notional;
    let row = assetRows[leg.asset];
    if (!row) {
      const asset = assets[leg.asset];
      row = createEmptyExposureRow(asset, getColorForAsset(asset, leg.asset));
      assetRows[leg.asset] = row;
      markOrder[leg.asset] = -1;
    }
    const direction = leg.sell ? -1 : 1;
    row.volume += direction * units;
    row.value = row.value! + direction * notional;
    if (markIndex > markOrder[leg.asset]) {
      row.rate = rate;
      markOrder[leg.asset] = markIndex;
    }
  }
  const hasMarginAllocation = usedMargin !== null && totalNotionalValue > 0;
  for (const row of assetRows) {
    if (row) row.value = hasMarginAllocation ? row.value! / totalNotionalValue * usedMargin : null;
  }
  const freeMarginAvailable = freeMargin !== null;
  const cashValue = freeMargin;
  if (cashValue !== null && cashValue !== 0) {
    const cash = createEmptyExposureRow(accountCurrency, getColorForAsset(accountCurrency, 0));
    cash.isCash = true;
    cash.volume = cashValue;
    cash.value = cashValue;
    cash.rate = 1;
    assetRows.push(cash);
  }

  const rows: ExposureRow[] = [];
  let maxAbsValue = 1;
  let totalLongValue = 0;
  let totalShortValue = 0;
  for (const row of assetRows) {
    if (!row) continue;
    const value = row.value ?? 0;
    const magnitude = Math.abs(value);
    if (!row.isCash && Math.abs(row.volume) <= 0.00000001 && magnitude <= 0.00000001) continue;
    row.longValue = Math.max(value, 0);
    row.shortValue = Math.max(-value, 0);
    if (!row.isCash || value > 0) maxAbsValue = Math.max(maxAbsValue, magnitude);
    rows.push(row);
  }
  rows.sort((left, right) => {
    if (left.isCash) return -1;
    if (right.isCash) return 1;
    return Math.abs(right.value ?? 0) - Math.abs(left.value ?? 0) || (left.asset < right.asset ? -1 : Number(left.asset > right.asset));
  });
  for (const row of rows) {
    row.graphPercent = getExposureGraphPercent(row, maxAbsValue);
    totalLongValue += row.longValue;
    totalShortValue += row.shortValue;
  }

  const longSegments: ExposurePieSegment[] = [];
  let cursor = -90;
  for (const row of rows) {
    if (row.longValue <= 0) continue;
    const percent = totalLongValue > 0 ? row.longValue / totalLongValue : 0;
    const startAngle = cursor;
    const endAngle = cursor + percent * 360;
    cursor = endAngle;
    longSegments.push({
      asset: row.asset,
      value: row.longValue,
      percent,
      color: row.color,
      startAngle,
      endAngle,
    });
  }

  const summary = {
    rows,
    longSegments,
    totalLongValue,
    totalShortValue,
    maxAbsValue,
    accountCurrency,
    freeMarginAvailable,
    cashValue,
    hasMarginAllocation,
  };
  if (serverMarksOnly) book.server = { margin: usedMargin, summary };
  else {
    book.live = { margin: usedMargin, summary };
    book.marksChanged = false;
  }
  return summary;
};

export const formatExposureVolume = (asset: string, value: number): string => {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (FIAT_ASSETS.has(asset)) {
    if (abs >= 1000000) return `${sign}${(abs / 1000000).toFixed(3)}M`;
    if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(3)}K`;
    return `${sign}${abs.toFixed(2)}`;
  }

  if (abs >= 1000) return `${sign}${abs.toFixed(0)}`;
  if (abs >= 1) return `${sign}${abs.toFixed(2)}`;
  return `${sign}${abs.toFixed(5)}`;
};
