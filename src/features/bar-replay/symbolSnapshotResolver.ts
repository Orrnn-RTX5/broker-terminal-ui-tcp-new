import {
  readRegisteredSymbolContractSpec,
  readRegisteredSymbolPriceSpec,
  readRegisteredSymbolStopsLevel,
} from '../../services/dailyChangePriceModeRegistry';
import { resolveTickStoreKey } from '../../store/tickStoreKey';
import { useAppStore, type Tick } from '../../store/useAppStore';
import { resolveTradeVolumeConstraints } from '../../utils/tradeVolume';
import {
  DEFAULT_REPLAY_INITIAL_BALANCE,
  DEFAULT_REPLAY_LEVERAGE,
  DEFAULT_REPLAY_SPREAD_POINTS,
} from './simulatedBroker';
import type { ReplayBrokerOverrides, ReplaySymbolSnapshot } from './types';

const DEFAULT_REPLAY_DIGITS = 5;
const DEFAULT_REPLAY_CONTRACT_SIZE = 100_000;
const DEFAULT_REPLAY_ACCOUNT_CURRENCY = 'USD';
const DEFAULT_REPLAY_LOT_DIVISOR = 1;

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

type UnknownRecord = Record<string, unknown>;

const asRecord = (value: unknown): UnknownRecord | undefined => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : undefined
);

const normalizeSymbolKey = (value: unknown): string => (
  String(value ?? '').trim().toUpperCase()
);

const toPositiveFinite = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const toNonNegativeFinite = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const toValidDigits = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 12 ? parsed : undefined;
};

const collectSpecSources = (instrument: UnknownRecord | undefined): UnknownRecord[] => {
  if (!instrument) return [];
  const brokerSpec = asRecord(instrument.brokerSpecification);
  const directSpec = asRecord(instrument.specification);
  const nestedSpec = asRecord(brokerSpec?.specification);
  return [instrument, brokerSpec, directSpec, nestedSpec].filter(
    (source): source is UnknownRecord => source !== undefined,
  );
};

const readFirstNumber = (
  sources: readonly UnknownRecord[],
  keys: readonly string[],
  validator: (value: unknown) => number | undefined,
): number | undefined => {
  for (const source of sources) {
    for (const key of keys) {
      if (!(key in source)) continue;
      const valid = validator(source[key]);
      if (valid !== undefined) return valid;
    }
  }
  return undefined;
};

const findStoreInstrument = (
  appState: unknown,
  rawSymbol: string,
  normalizedSymbol: string,
): UnknownRecord | undefined => {
  const stateRecord = asRecord(appState);
  if (!stateRecord || !normalizedSymbol) return undefined;

  for (const collectionKey of ['instruments', 'symbols'] as const) {
    const candidate = stateRecord[collectionKey];
    if (Array.isArray(candidate)) {
      for (const entry of candidate) {
        const record = asRecord(entry);
        if (!record) continue;
        const entrySymbol = normalizeSymbolKey(record.symbol ?? record.name);
        if (entrySymbol === normalizedSymbol) return record;
      }
    } else {
      const mapRecord = asRecord(candidate);
      if (!mapRecord) continue;
      const direct = asRecord(mapRecord[normalizedSymbol] ?? mapRecord[rawSymbol]);
      if (direct) return direct;
      for (const [key, entry] of Object.entries(mapRecord)) {
        const record = asRecord(entry);
        if (!record) continue;
        if (
          normalizeSymbolKey(key) === normalizedSymbol
          || normalizeSymbolKey(record.symbol ?? record.name) === normalizedSymbol
        ) {
          return record;
        }
      }
    }
  }

  return undefined;
};

const findTickForSymbol = (
  ticks: Record<string, Tick> | undefined,
  tickLookup: Record<string, string> | undefined,
  rawSymbol: string,
  normalizedSymbol: string,
): Tick | undefined => {
  if (!ticks || !normalizedSymbol) return undefined;

  const resolvedKey = resolveTickStoreKey(ticks, tickLookup ?? {}, rawSymbol);
  if (resolvedKey && ticks[resolvedKey]) {
    return ticks[resolvedKey];
  }

  for (const [key, tick] of Object.entries(ticks)) {
    if (!tick) continue;
    if (
      normalizeSymbolKey(key) === normalizedSymbol
      || normalizeSymbolKey(tick.symbol) === normalizedSymbol
    ) {
      return tick;
    }
  }

  return undefined;
};

const parseSymbolPair = (symbol: string): { base: string; quote: string } | null => {
  const cleaned = symbol.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (!cleaned) return null;

  for (const base of KNOWN_ASSETS) {
    if (!cleaned.startsWith(base)) continue;
    const remainder = cleaned.slice(base.length);
    for (const quote of KNOWN_ASSETS) {
      if (remainder.startsWith(quote)) {
        return { base, quote };
      }
    }
  }

  if (cleaned.length >= 6) {
    return {
      base: cleaned.slice(0, 3),
      quote: cleaned.slice(3, 6),
    };
  }

  return null;
};

const resolveCrossQuoteToAccountRate = (
  symbol: string,
  accountCurrency: string,
  ticks: Record<string, Tick> | undefined,
  tickLookup: Record<string, string> | undefined,
): number | undefined => {
  if (!ticks) return undefined;
  const pair = parseSymbolPair(symbol);
  if (!pair) return undefined;

  const isAccountEquivalent = (currency: string): boolean => (
    currency === accountCurrency
    || (accountCurrency === 'USD' && (currency === 'USDT' || currency === 'USDC'))
  );

  if (isAccountEquivalent(pair.quote) || isAccountEquivalent(pair.base)) {
    return undefined;
  }

  const directSymbol = `${pair.quote}${accountCurrency}`;
  const directTick = findTickForSymbol(ticks, tickLookup, directSymbol, directSymbol);
  const directBid = toPositiveFinite(directTick?.bid);
  if (directBid !== undefined) {
    return directBid;
  }

  const inverseSymbol = `${accountCurrency}${pair.quote}`;
  const inverseTick = findTickForSymbol(ticks, tickLookup, inverseSymbol, inverseSymbol);
  const inverseBid = toPositiveFinite(inverseTick?.bid);
  if (inverseBid !== undefined) {
    return 1 / inverseBid;
  }

  return undefined;
};

/**
 * Upper bound on auto-inherited spread as a fraction of reference Bid price (0.05% = 5 bps).
 * Prevents a transient wide live-tick spread spike at replay start from permanently freezing
 * oversized Buy fill gaps far above the chart candles (explicit user overrides remain uncapped).
 */
const MAX_AUTO_INHERITED_SPREAD_RATIO = 0.0005;

const readInstrumentSpreadPoints = (
  digits: number,
  pointSize: number,
  specSources: readonly UnknownRecord[],
): number | undefined => {
  // Explicit spread-in-points fields on the instrument specification.
  const explicitSpreadPoints = readFirstNumber(
    specSources,
    ['spreadPoints', 'spread_points', 'fixedSpreadPoints', 'fixed_spread_points'],
    toNonNegativeFinite,
  );
  if (explicitSpreadPoints !== undefined) {
    return Math.round(explicitSpreadPoints);
  }

  // Generic `spread` field on the instrument (price delta vs integer points).
  const instrumentSpread = readFirstNumber(specSources, ['spread'], toNonNegativeFinite);
  if (instrumentSpread !== undefined) {
    if (instrumentSpread === 0) return 0;
    if (digits > 0 && instrumentSpread < 1 && !Number.isInteger(instrumentSpread)) {
      return Math.max(0, Math.round(instrumentSpread / pointSize));
    }
    return Math.max(0, Math.round(instrumentSpread));
  }

  return undefined;
};

const clampAutoInheritedSpreadPoints = (
  rawPoints: number,
  referenceBid: number | undefined,
  pointSize: number,
  specSpreadPoints: number | undefined,
): number => {
  if (!referenceBid || !Number.isFinite(referenceBid) || referenceBid <= 0) {
    return rawPoints;
  }
  const maxPoints = Math.max(
    DEFAULT_REPLAY_SPREAD_POINTS,
    Math.round((referenceBid * MAX_AUTO_INHERITED_SPREAD_RATIO) / pointSize),
  );
  if (rawPoints <= maxPoints) {
    return rawPoints;
  }
  if (specSpreadPoints !== undefined && specSpreadPoints <= maxPoints) {
    return specSpreadPoints;
  }
  return maxPoints;
};

const resolveSpreadPoints = (
  digits: number,
  tick: Tick | undefined,
  specSources: readonly UnknownRecord[],
): number => {
  const pointSize = 10 ** -digits;
  const specSpreadPoints = readInstrumentSpreadPoints(digits, pointSize, specSources);

  // 1. Live tick Bid/Ask difference in points (most accurate active market spread),
  // guarded against transient wide spikes that would push simulated BUY fills far off-candle.
  if (
    tick
    && Number.isFinite(tick.bid)
    && Number.isFinite(tick.ask)
    && tick.bid > 0
    && tick.ask >= tick.bid
  ) {
    const liveSpreadPoints = Math.max(0, Math.round((tick.ask - tick.bid) / pointSize));
    return clampAutoInheritedSpreadPoints(liveSpreadPoints, tick.bid, pointSize, specSpreadPoints);
  }

  // 2. Instrument Bid/Ask snapshot in points.
  const instBid = readFirstNumber(specSources, ['bid'], toPositiveFinite);
  const instAsk = readFirstNumber(specSources, ['ask'], toPositiveFinite);
  if (instBid !== undefined && instAsk !== undefined && instAsk >= instBid) {
    const instSpreadPoints = Math.max(0, Math.round((instAsk - instBid) / pointSize));
    return clampAutoInheritedSpreadPoints(instSpreadPoints, instBid, pointSize, specSpreadPoints);
  }

  // 3. Explicit or generic spread field on the instrument specification.
  if (specSpreadPoints !== undefined) {
    return specSpreadPoints;
  }

  // 4. Fallback to tick's price-unit spread if bid/ask were unavailable.
  const tickSpread = toNonNegativeFinite(tick?.spread);
  if (tickSpread !== undefined) {
    const tickSpreadPoints = Math.max(0, Math.round(tickSpread / pointSize));
    return clampAutoInheritedSpreadPoints(tickSpreadPoints, toPositiveFinite(tick?.bid), pointSize, specSpreadPoints);
  }

  return DEFAULT_REPLAY_SPREAD_POINTS;
};

/**
 * Resolves a frozen symbol/account specification snapshot for the Bar Replay
 * simulated broker by reading active terminal metadata from `useAppStore`,
 * `dailyChangePriceModeRegistry`, and `resolveTradeVolumeConstraints`.
 */
export const resolveReplaySymbolSnapshot = (symbol: string): ReplaySymbolSnapshot => {
  const rawSymbol = String(symbol ?? '').trim();
  const normalizedSymbol = normalizeSymbolKey(rawSymbol);

  const appState = useAppStore.getState();
  const ticks = appState.ticks;
  const tickLookup = appState.tickLookup;
  const account = appState.account;

  const instrument = findStoreInstrument(appState, rawSymbol, normalizedSymbol);
  const specSources = collectSpecSources(instrument);
  const tick = findTickForSymbol(ticks, tickLookup, rawSymbol, normalizedSymbol);

  const registeredPriceSpec = readRegisteredSymbolPriceSpec(rawSymbol);
  const registeredContractSpec = readRegisteredSymbolContractSpec(rawSymbol);
  const registeredStopsLevel = readRegisteredSymbolStopsLevel(rawSymbol);

  const digits = toValidDigits(registeredPriceSpec.digits)
    ?? readFirstNumber(specSources, ['digits'], toValidDigits)
    ?? toValidDigits(tick?.digits)
    ?? DEFAULT_REPLAY_DIGITS;

  const fallbackTickSize = Number((10 ** -digits).toFixed(digits));
  const tickSize = toPositiveFinite(registeredPriceSpec.tickSize)
    ?? readFirstNumber(
      specSources,
      ['tickSize', 'tick_size', 'pointSize', 'point_size', 'point'],
      toPositiveFinite,
    )
    ?? fallbackTickSize;

  const contractSize = toPositiveFinite(registeredContractSpec.contractSize)
    ?? readFirstNumber(
      specSources,
      ['contractSize', 'contract_size', 'trade_contract_size', 'tradeContractSize'],
      toPositiveFinite,
    )
    ?? DEFAULT_REPLAY_CONTRACT_SIZE;

  const volumeConstraints = resolveTradeVolumeConstraints({
    minVolume: readFirstNumber(
      specSources,
      ['minVolume', 'min_volume', 'volume_min', 'volumeMin', 'min_lot', 'minLot'],
      toPositiveFinite,
    ),
    maxVolume: readFirstNumber(
      specSources,
      ['maxVolume', 'max_volume', 'volume_max', 'volumeMax', 'max_lot', 'maxLot'],
      toPositiveFinite,
    ),
    volumeStep: readFirstNumber(
      specSources,
      ['volumeStep', 'volume_step', 'lot_step', 'lotStep'],
      toPositiveFinite,
    ),
  });

  const stopsLevel = toNonNegativeFinite(registeredStopsLevel)
    ?? readFirstNumber(
      specSources,
      ['stopsLevel', 'stops_level', 'trade_stops_level', 'tradeStopsLevel'],
      toNonNegativeFinite,
    )
    ?? 0;

  const spreadPoints = resolveSpreadPoints(digits, tick, specSources);

  const commissionPerLot = readFirstNumber(
    specSources,
    ['commission', 'commissionPerLot', 'commission_per_lot'],
    toNonNegativeFinite,
  ) ?? 0;

  const leverage = toPositiveFinite(account?.leverage) ?? DEFAULT_REPLAY_LEVERAGE;

  const rawCurrency = typeof account?.currency === 'string'
    ? account.currency.trim().toUpperCase()
    : '';
  const accountCurrency = rawCurrency || DEFAULT_REPLAY_ACCOUNT_CURRENCY;

  const lotDivisor = readFirstNumber(
    specSources,
    ['lotDivisor', 'lot_divisor'],
    toPositiveFinite,
  ) ?? DEFAULT_REPLAY_LOT_DIVISOR;

  const quoteToAccountRate = resolveCrossQuoteToAccountRate(
    normalizedSymbol,
    accountCurrency,
    ticks,
    tickLookup,
  );

  return {
    symbol: rawSymbol || normalizedSymbol,
    digits,
    tickSize,
    contractSize,
    minVolume: volumeConstraints.min,
    maxVolume: volumeConstraints.max,
    volumeStep: volumeConstraints.step,
    stopsLevel,
    spreadPoints,
    commissionPerLot,
    leverage,
    accountCurrency,
    lotDivisor,
    ...(quoteToAccountRate !== undefined ? { quoteToAccountRate } : {}),
  };
};

/**
 * Creates default simulated broker overrides where leverage, spread, and
 * commission inherit the active symbol/account snapshot unless overridden.
 */
export const createDefaultReplayOverrides = (
  initialBalance = DEFAULT_REPLAY_INITIAL_BALANCE,
): ReplayBrokerOverrides => ({
  initialBalance: toPositiveFinite(initialBalance) ?? DEFAULT_REPLAY_INITIAL_BALANCE,
  leverageOverride: null,
  spreadPointsOverride: null,
  commissionPerLotOverride: null,
});
