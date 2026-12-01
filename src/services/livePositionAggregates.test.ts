import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyHeldAccountDisplay,
  isAccountMetricStale,
  resolveTradeAccountMetrics,
  type TradeAccountMetricInput,
} from '../components/BottomDock.trade';
import {
  computeLiveAccountMetricsFromAggregates,
  prepareAccountProfitBook,
  getLiveBulkCloseCounts,
  getLiveSymbolPnLFromSource,
  getPositionAggregatesForArray,
} from './livePositionAggregates';
import { getLivePositionProfit, getLivePositionRoundedProfit } from './livePositionMetrics';
import { createLiveAccountMetrics } from '../hooks/useLiveAccountMetrics';
import { normalizeAccountMetrics } from './accountMetrics';
import type { Account } from '../store/useAppStore';
import { getLiveQuoteSequence, invalidateLiveQuote, resetLiveQuotesForTests, setLiveQuote } from './liveQuotes';

type Row = Record<string, unknown>;

const row = (id: number, symbol: string, side: 'BUY' | 'SELL', volume: number, open: number, profit: number, extra: Row = {}): Row => ({
  id,
  symbol,
  side,
  volume,
  price_open: open,
  price_current: open,
  profit,
  hasBackendProfit: true,
  hasBackendCurrentPrice: true,
  contractSize: symbol === 'XAUUSD' ? 100 : 100000,
  margin: 50,
  swap: -0.1,
  ...extra,
});

// Deterministic pseudo-random rows over USD-quoted, USD-based and cross symbols.
const buildPositions = (count: number): Row[] => {
  const symbols = ['EURUSD', 'GBPUSD', 'XAUUSD', 'USDJPY', 'EURGBP'];
  const opens: Record<string, number> = { EURUSD: 1.08, GBPUSD: 1.27, XAUUSD: 2000, USDJPY: 150, EURGBP: 0.85 };
  let seed = 7;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  return Array.from({ length: count }, (_, index) => {
    const symbol = symbols[index % symbols.length];
    const open = opens[symbol] * (1 + (rand() - 0.5) * 0.01);
    const volume = Math.round((0.01 + rand() * 0.5) * 100) / 100;
    return row(1000 + index, symbol, rand() > 0.5 ? 'BUY' : 'SELL', volume, open, Math.round((rand() - 0.5) * 400) / 100);
  });
};

const QUOTES: Record<string, [number, number]> = {
  EURUSD: [1.0842, 1.0844],
  GBPUSD: [1.2655, 1.2657],
  XAUUSD: [2011.4, 2011.9],
  USDJPY: [149.21, 149.23],
  EURGBP: [0.8561, 0.8563],
};

const applyQuotes = () => {
  for (const [symbol, [bid, ask]] of Object.entries(QUOTES)) setLiveQuote({ symbol, bid, ask });
};

describe('livePositionAggregates', () => {
  beforeEach(() => resetLiveQuotesForTests());

  it('reports no floating P/L when a position has no backend profit', () => {
    const positions = [...buildPositions(10), row(9999, 'EURUSD', 'BUY', 0.1, 1.08, 0, { hasBackendProfit: false, profit: undefined, price_current: undefined, hasBackendCurrentPrice: false })];
    const agg = getPositionAggregatesForArray(positions);
    expect(agg.staticMissingProfitCount + agg.bySymbol.get('EURUSD')!.buyFallbackMissing).toBeGreaterThan(0);
  });

  it('Close In-Profit / In-Loss counts equal the per-position counts at the live prices', () => {
    const positions = buildPositions(200);
    applyQuotes();
    const counts = getLiveBulkCloseCounts(positions);
    let profitable = 0;
    let losing = 0;
    for (const p of positions) {
      const profit = getLivePositionRoundedProfit(p);
      if (profit === null) continue;
      if (profit > 0) profitable += 1;
      else if (profit < 0) losing += 1;
    }
    expect(counts).toEqual({ all: 200, profitable, losing });
  });

  it('counts a position that cannot be priced live exactly once (no quote, volume 0, unknown contract)', () => {
    // EURUSD is a live (quote_usd) symbol. One row is live-eligible; two are not: volume 0 and
    // an explicit 0 contract size. All three carry a backend profit > 0.
    const positions = [
      row(9001, 'EURUSD', 'BUY', 0.1, 1.08, 5),
      row(9002, 'EURUSD', 'BUY', 0, 1.08, 7),
      row(9003, 'EURUSD', 'SELL', 0.1, 1.08, 9, { contractSize: 0 }),
    ];
    // Before any tick: every row falls back to its backend profit; each is counted once.
    expect(getLiveBulkCloseCounts(positions)).toEqual({ all: 3, profitable: 3, losing: 0 });
    // After a tick: the eligible row is live-priced; the two ineligible rows still count once.
    setLiveQuote({ symbol: 'EURUSD', bid: 1.07, ask: 1.0702 });
    const counts = getLiveBulkCloseCounts(positions);
    expect(counts.profitable + counts.losing).toBeLessThanOrEqual(counts.all);
    expect(counts).toEqual({ all: 3, profitable: 2, losing: 1 });
  });

  it('per-symbol live P/L equals the sum of the per-position selector', () => {
    const positions = buildPositions(80);
    applyQuotes();
    const result = getLiveSymbolPnLFromSource(positions, 'eurusd');
    const eur = positions.filter((p) => p.symbol === 'EURUSD');
    expect(result.count).toBe(eur.length);
    expect(result.totalPnL).toBeCloseTo(eur.reduce((sum, p) => sum + (getLivePositionProfit(p) as number), 0), 6);
  });

  // Fully hedged pair: 10 lots buy and 10 lots sell on one symbol. The open-price margins sum to 73614.00.
  const hedgedPair = (): Row[] => [
    row(7001, 'XAUUSD', 'BUY', 10, 3680.76, -400.2, { margin: 36807.6, swap: 0 }),
    row(7002, 'XAUUSD', 'SELL', 10, 3680.64, -348.2, { margin: 36806.4, swap: 0 }),
  ];

  it('a fully hedged pair uses the server used margin of 0 instead of the sum of open-price margins', () => {
    const metrics = resolveTradeAccountMetrics({
      balance: 1000000, credit: 0, equity: 999251.6, margin: 0, freeMargin: 999251.6, marginLevel: 0,
      unrealizedPL: -748.4, hasBackendMargin: true, hasBackendFreeMargin: true, hasBackendMarginLevel: true,
    });
    const live = repriceHedge(metrics);
    expect(live.margin).toBe(0);
    expect(live.equity as number).toBeCloseTo(999221.6, 6);
    expect(live.freeMargin).toBe(live.equity);
    // Zero used margin has no margin level (same convention as the pre-trade footer): unavailable, not Infinity or NaN.
    expect(live.marginLevel).toBeNull();
  });

  it('uses a positive server used margin instead of the open-price estimate', () => {
    const metrics = resolveTradeAccountMetrics({
      balance: 1000000, credit: 0, equity: 999251.6, margin: 5000, freeMargin: 994251.6, marginLevel: 19985.03,
      unrealizedPL: -748.4,
    });
    const live = repriceHedge(metrics);
    expect(live.margin).toBe(5000);
    expect(live.equity as number).toBeCloseTo(999221.6, 6);
    expect(live.freeMargin).toBe(live.equity! - 5000);
    expect(live.marginLevel).toBe(live.equity! / 5000 * 100);
  });

  it('shows no margin while no server used margin has arrived: the open-price estimate is never used', () => {
    const pending = resolveTradeAccountMetrics({
      balance: 1000000, credit: 0, equity: 999251.6, margin: 0, hasBackendMargin: false,
      freeMargin: 999251.6, hasBackendFreeMargin: false, marginLevel: 0, hasBackendMarginLevel: false,
      unrealizedPL: -748.4,
    });
    const live = repriceHedge(pending);
    expect(live.margin).toBeNull();
    expect(live.freeMargin).toBeNull();
    expect(live.marginLevel).toBeNull();

    const unavailable = resolveTradeAccountMetrics({
      balance: 1000000, credit: 0, equity: 999251.6, margin: 0, metricsMarginUnavailable: true,
      freeMargin: 999251.6, marginLevel: 0, unrealizedPL: -748.4,
    });
    const liveUnavailable = repriceHedge(unavailable);
    expect(liveUnavailable.margin).toBeNull();
  });

  // A scoped normalization: held figures only carry within one metrics scope (the scope includes the account).
  const norm = (payload: unknown, previous: Account | null, options: { scope?: string } = {}) => normalizeAccountMetrics(
    payload,
    previous,
    { scope: 'acct-1', ...options },
  );

  const footer = (account: TradeAccountMetricInput, positions: Row[] = hedgedPair()) =>
    createLiveAccountMetrics(account, positions).getSnapshot();

  // Account-metrics frames, normalized the way the socket and REST paths normalize them.
  const frame = (overrides: Record<string, unknown>) => ({
    balance: 1000000, credit: 0, equity: 999251.6, floating_pnl: -748.4,
    used_margin: 0, free_margin: 999251.6, margin_level: 0,
    ...overrides,
  });

  it('a fully hedged pair keeps the last valid server margin of 0 on a stale frame, never the open-price sum', () => {
    const valid = norm(frame({ publication_token: '10000000000000000001' }), null);
    const stale = norm(
      frame({ publication_token: '10000000000000000002', status: 'stale', used_margin: 0 }),
      valid,
    );
    const live = footer(stale);
    expect(live.margin).toBe(0);
    expect(live.envelopeStale).toBe(true);
    expect(live.marginLevel).toBeNull();
    // The held free margin of the last valid frame is kept, not recomputed.
    expect(live.freeMargin as number).toBeCloseTo(999251.6, 6);
  });

  it('a fresh frame replaces a stale margin at once', () => {
    const valid = norm(frame({ publication_token: '10000000000000000001' }), null);
    const stale = norm(frame({ publication_token: '10000000000000000002', status: 'stale' }), valid);
    const fresh = norm(
      frame({ publication_token: '10000000000000000003', used_margin: 25.08, free_margin: 999226.52, margin_level: 39872.41 }),
      stale,
    );
    const live = footer(fresh);
    expect(live.margin).toBe(25.08);
    expect(live.envelopeStale).toBeFalsy();
    expect(live.marginLevel).toBe(39872.41);
  });

  it('shows no margin before the first server value, even on a stale first frame', () => {
    const first = norm(frame({ publication_token: '10000000000000000001', status: 'stale' }), null);
    const live = footer(first);
    expect(live.margin).toBeNull();
    expect(live.freeMargin).toBeNull();
    expect(live.marginLevel).toBeNull();
  });

  it('shows no margin level when the margin is 0, even if the server sends a positive level', () => {
    const metrics = resolveTradeAccountMetrics({
      balance: 1000000, credit: 0, equity: 999251.6, margin: 0, freeMargin: 999251.6, marginLevel: 1500,
      unrealizedPL: -748.4, hasBackendMargin: true, hasBackendFreeMargin: true, hasBackendMarginLevel: true,
    });
    expect(metrics.marginLevel).toBeNull();
    const live = computeLiveAccountMetricsFromAggregates(metrics, null, 0, 0);
    expect(live.marginLevel).toBeNull();
  });

  it('does not carry the previous account margin into a new account', () => {
    const accountA = norm(
      frame({ publication_token: '10000000000000000001', used_margin: 5000, free_margin: 994251.6, margin_level: 19985.03 }),
      null,
      { scope: 'account-A' },
    );
    const accountB = norm(
      frame({ publication_token: '20000000000000000001', status: 'stale' }),
      accountA,
      { scope: 'account-B' },
    );
    const metrics = resolveTradeAccountMetrics(accountB);
    expect(metrics.margin).toBeNull();
    expect(metrics.freeMargin).toBeNull();
    expect(metrics.marginLevel).toBeNull();
    expect(metrics.envelopeStale).toBeFalsy();
  });

  it('keeps a positive server margin unchanged on a fresh frame', () => {
    const valid = norm(
      frame({ publication_token: '10000000000000000001', used_margin: 5000, free_margin: 994251.6, margin_level: 19985.03 }),
      null,
    );
    const live = footer(valid);
    expect(live.margin).toBe(5000);
    expect(live.freeMargin as number).toBeCloseTo(999251.6 - 5000, 6);
    expect(live.marginLevel).toBe(19985.03);
    expect(live.envelopeStale).toBeFalsy();
  });

  it('a margin-unavailable frame holds the last valid margin and keeps balance and equity visible', () => {
    const valid = norm(
      frame({ publication_token: '10000000000000000001', used_margin: 5000, free_margin: 994251.6, margin_level: 19985.03 }),
      null,
    );
    const unavailable = norm(
      frame({ publication_token: '10000000000000000002', available: false, reason: 'margin_unavailable' }),
      valid,
    );
    const live = footer(unavailable);
    expect(live.balance).toBe(1000000);
    expect(live.equity as number).toBeCloseTo(999251.6, 6);
    expect(live.margin).toBe(5000);
    expect(live.freeMargin as number).toBeCloseTo(994251.6, 6);
    // Margin-only: balance and equity stay fresh and live; only margin, free margin and level are held.
    expect(live.envelopeStale).toBe(false);
    expect(isAccountMetricStale(live, 'margin')).toBe(true);
  });

  const quoteTime = 1_789_558_200_000;
  function repriceHedge(metrics: ReturnType<typeof resolveTradeAccountMetrics>) {
    const terms = { calc_mode: 'cfd', profit_currency: 'USD', lot_divisor: 1, digits: 5 };
    const [buy, sell] = hedgedPair();
    const book = prepareAccountProfitBook(metrics, [
      { ...buy, ...terms, price_current: 3680.3598 },
      { ...sell, ...terms, price_current: 3680.9882 },
    ], 'USD', 2);
    expect(book).not.toBeNull();
    const after = getLiveQuoteSequence();
    setLiveQuote({ symbol: 'XAUUSD', bid: 3680.3798, ask: 3681.0382, timestamp: quoteTime });
    return computeLiveAccountMetricsFromAggregates(metrics, book, after, quoteTime);
  }
  // Complete position snapshots use the shape from encodeRAMTickPositionRow.
  const valuationRows = [
    row(7011, 'EURUSD', 'BUY', 2, 1.1, 20, {
      calc_mode: 'forex', profit_currency: 'USD', digits: 5, lot_divisor: 10,
      price_current: 1.101, swap: -2.5, commission: -4, margin: 700,
    }),
    row(7012, 'EURUSD', 'SELL', 1, 1.102, 8, {
      calc_mode: 'forex', profit_currency: 'USD', digits: 5, lot_divisor: 10,
      price_current: 1.1012, swap: -0.5, commission: -2, margin: 350,
    }),
  ];
  const serverFrame = (extra: Row = {}) => ({
    currency: 'USD', currency_digits: 2, balance: 994, credit: 25, equity: 1044,
    floating_pnl: 28, used_margin: 40, free_margin: 1004, margin_level: 2610, ...extra,
  });

  it.each([0, 4_200])('matches the next server account frame to display rounding with used margin %i', (margin) => {
    const initial = normalizeAccountMetrics(serverFrame({
      balance: 99_994, equity: 100_044, used_margin: margin,
      free_margin: 100_044 - margin, margin_level: margin ? 2382 : 0,
    }));
    const baseline = applyHeldAccountDisplay(resolveTradeAccountMetrics(initial), initial);
    const book = prepareAccountProfitBook(baseline, valuationRows, initial.currency, 2);
    expect(book).not.toBeNull();
    const after = getLiveQuoteSequence();
    setLiveQuote({ symbol: 'EURUSD', bid: 1.102025, ask: 1.102225, timestamp: quoteTime });
    const live = computeLiveAccountMetricsFromAggregates(baseline, book, after, quoteTime);
    // Gateway gross row profits: 40.60 and -2.30. Equity includes -3.00
    // swap, +25.00 credit and the balance that already includes the commission.
    const nextEquity = 100_054.30;
    const expected = serverFrame({
      balance: 99_994, floating_pnl: 38.30, equity: nextEquity, used_margin: margin, free_margin: nextEquity - margin,
      margin_level: margin ? 2382.25 : null,
    });
    expect(live.floatingPnL).toBeCloseTo(expected.floating_pnl, 2);
    expect(live.equity).toBeCloseTo(expected.equity, 2);
    expect(live.freeMargin).toBeCloseTo(expected.free_margin, 2);
    expect(live.margin).toBe(expected.used_margin);
    if (margin) expect(live.marginLevel).toBeCloseTo(expected.margin_level!, 2);
    else expect(live.marginLevel).toBeNull();

    const authoritative = normalizeAccountMetrics({ ...expected, equity: 100_054.32, free_margin: 100_054.32 - margin }, initial);
    expect(createLiveAccountMetrics(authoritative, valuationRows).getSnapshot().equity).toBe(100_054.32);
  });

  it('matches the futures tick-value formula and rounds negative half cents away from zero', () => {
    const initial = normalizeAccountMetrics(serverFrame({ floating_pnl: 0, equity: 1019, free_margin: 979 }));
    const baseline = applyHeldAccountDisplay(resolveTradeAccountMetrics(initial), initial);
    const book = prepareAccountProfitBook(baseline, [
      row(7013, 'TESTFUT', 'BUY', 1, 100, 0, {
        calc_mode: 'futures', profit_currency: 'USD', digits: 2, lot_divisor: 1,
        tick_size: 0.1, tick_value: 0.05, swap: 0,
      }),
    ], initial.currency, 2);
    expect(book).not.toBeNull();
    const after = getLiveQuoteSequence();
    setLiveQuote({ symbol: 'TESTFUT', bid: 99.99, ask: 100, timestamp: quoteTime });
    const live = computeLiveAccountMetricsFromAggregates(baseline, book, after, quoteTime);
    expect(live.floatingPnL).toBe(-0.01);
    expect(live.equity).toBeCloseTo(1018.99, 2);
  });

  it('matches per-ticket half-away rounding for a 1,000-ticket book as prices cross open prices', () => {
    const metrics = resolveTradeAccountMetrics({ equity: 1000, unrealizedPL: 0 });
    const tickets = Array.from({ length: 1000 }, (_, i) => {
      const open = (9990 + i % 23) / 100;
      return row(i + 1, 'TESTFUT', i % 3 ? 'BUY' : 'SELL', 1 + i % 4, open, 0, {
        calc_mode: 'futures', profit_currency: 'EUR', digits: 2, lot_divisor: 1,
        tick_size: 0.1, tick_value: 0.05,
      });
    });
    const book = prepareAccountProfitBook(metrics, tickets, 'EUR', 2);
    expect(book?.symbols).toHaveLength(1);
    const after = getLiveQuoteSequence();
    for (let ticks = 9987; ticks < 10016; ticks++) {
      setLiveQuote({ symbol: 'TESTFUT', bid: ticks / 100, ask: (ticks + 2) / 100, timestamp: quoteTime });
      const expected = tickets.reduce((sum, _, i) => {
        const open = 9990 + i % 23;
        const numerator = (i % 3 ? ticks - open : open - (ticks + 2)) * (1 + i % 4);
        return sum + Math.sign(numerator) * Math.floor((Math.abs(numerator) + 1) / 2);
      }, 0);
      const actual = computeLiveAccountMetricsFromAggregates(metrics, book, after, quoteTime);
      expect(actual.floatingPnL).toBe(expected / 100);
    }
  });

  it('reprices the above-cap USD CFD alongside an indexed side', () => {
    const metrics = resolveTradeAccountMetrics({ equity: 1000.01, unrealizedPL: 0.01 });
    const terms = { calc_mode: 'cfd', profit_currency: 'USD', digits: 4, lot_divisor: 1 };
    const book = prepareAccountProfitBook(metrics, [
      row(1, 'TESTCFD', 'BUY', 0.01, 100, 0.01, { ...terms, contract_size: 1, price_current: 101 }),
      row(2, 'TESTCFD', 'SELL', 1, 200, 0, { ...terms, contract_size: 100 }),
    ], 'USD', 2);
    expect(book?.symbols).toHaveLength(1);
    const after = getLiveQuoteSequence();
    for (const [bid, ask, expected] of [[200, 200, 1], [200, 200.01, 0], [99.5, 200, -0.01]]) {
      setLiveQuote({ symbol: 'TESTCFD', bid, ask, timestamp: quoteTime });
      const live = computeLiveAccountMetricsFromAggregates(metrics, book, after, quoteTime);
      expect(live.floatingPnL).toBeCloseTo(expected, 8);
      expect(live.equity).toBeCloseTo(1000 + expected, 8);
    }
  });

  it.each([
    { digits: 2, large: 40_000_000_000_000, baseline: 40_000_000_000_000.01,
      priceDigits: 4, volume: 0.01, mark: 101, profit: 0.01, bid: 99, expected: '-0.01' },
    { digits: 8, large: 37_000_000, baseline: 37_000_000.00000002,
      priceDigits: 8, volume: 0.0001, mark: 100.0002, profit: 0.00000002, bid: 99.9992, expected: '-0.00000008' },
  ])('preserves the final display unit after above-cap cancellation at $digits currency digits', (fixture) => {
    const { digits, large, baseline, priceDigits, volume, mark, profit, bid, expected } = fixture;
    const terms = { calc_mode: 'cfd', profit_currency: 'USD', lot_divisor: 1, contract_size: 1 };
    const metrics = resolveTradeAccountMetrics({ equity: baseline, unrealizedPL: baseline });
    const book = prepareAccountProfitBook(metrics, [
      row(1, 'LARGEUSD', 'BUY', large, 1, large, { ...terms, digits: 0, price_current: 2 }),
      row(2, 'SMALLUSD', 'BUY', volume, 100, profit, { ...terms, digits: priceDigits, price_current: mark }),
    ], 'USD', digits);
    expect(Array.isArray(book?.symbols[1].buy)).toBe(true);
    const after = getLiveQuoteSequence();
    setLiveQuote({ symbol: 'LARGEUSD', bid: 1, ask: 1, timestamp: quoteTime });
    setLiveQuote({ symbol: 'SMALLUSD', bid, ask: bid, timestamp: quoteTime });
    const live = computeLiveAccountMetricsFromAggregates(metrics, book, after, quoteTime);
    expect(live.floatingPnL?.toFixed(digits)).toBe(expected);
    expect(live.equity?.toFixed(digits)).toBe(expected);
  });

  it.each([2, 8])('matches independent ticket sums over seeded quote sequences at %i currency digits', (digits) => {
    const moneyScale = 10 ** digits;
    const priceDigits = digits === 2 ? 4 : 8;
    const priceScale = 10 ** priceDigits;
    const centerTicks = 100 * priceScale;
    const volumeScale = digits === 2 ? 100 : 10_000;
    const large = digits === 2 ? 40_000_000_000_000 : 37_000_000;
    const terms = { calc_mode: 'cfd', profit_currency: 'USD', lot_divisor: 1, contract_size: 1 };
    let seed = 0xc0ffee;
    const randomBelow = (limit: number) => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return Math.floor(seed * limit / 2 ** 32);
    };
    const symbols = ['SMALLUSD', 'OTHERUSD'];
    const tickets = Array.from({ length: 32 }, (_, i) => ({
      symbolIndex: i % symbols.length,
      sell: i % 4 >= 2,
      openTicks: centerTicks + randomBelow(40_001) - 20_000,
      volumeUnits: i < 4 ? 1 : 1 + randomBelow(10_000),
    }));
    const equityOffset = 20;
    const metrics = resolveTradeAccountMetrics({ equity: large + equityOffset, unrealizedPL: large });
    const book = prepareAccountProfitBook(metrics, [
      row(1, 'LARGEUSD', 'BUY', large, 1, large, { ...terms, digits: 0, price_current: 2 }),
      row(2, 'HEDGEUSD', 'SELL', large, 1, 0, { ...terms, digits: 0 }),
      ...tickets.map(({ symbolIndex, sell, openTicks, volumeUnits }, i) => row(
        i + 3, symbols[symbolIndex], sell ? 'SELL' : 'BUY', volumeUnits / volumeScale,
        openTicks / priceScale, 0, { ...terms, digits: priceDigits },
      )),
    ], 'USD', digits);
    expect(Array.isArray(book?.symbols[2].buy)).toBe(true);
    const after = getLiveQuoteSequence();
    const denominator = BigInt(priceScale * volumeScale / moneyScale);
    for (let tick = 0; tick < 128; tick++) {
      const largeMark = 1 + randomBelow(2);
      setLiveQuote({ symbol: 'LARGEUSD', bid: largeMark, ask: largeMark, timestamp: quoteTime });
      setLiveQuote({ symbol: 'HEDGEUSD', bid: largeMark, ask: largeMark, timestamp: quoteTime });
      const quotes = symbols.map((symbol) => {
        const bid = centerTicks + randomBelow(60_001) - 30_000;
        const ask = bid + 1 + randomBelow(500);
        setLiveQuote({ symbol, bid: bid / priceScale, ask: ask / priceScale, timestamp: quoteTime });
        return { bid, ask };
      });
      // The first two tickets offset at each shared mark. Round every other ticket in integer units.
      const expectedUnits = tickets.reduce((sum, { symbolIndex, sell, openTicks, volumeUnits }) => {
        const { bid, ask } = quotes[symbolIndex];
        const numerator = BigInt((sell ? openTicks - ask : bid - openTicks) * volumeUnits);
        const magnitude = numerator < 0n ? -numerator : numerator;
        const rounded = (2n * magnitude + denominator) / (2n * denominator);
        return sum + (numerator < 0n ? -rounded : rounded);
      }, 0n);
      const live = computeLiveAccountMetricsFromAggregates(metrics, book, after, quoteTime);
      expect(live.floatingPnL, `tick ${tick}`).toBe(Number(expectedUnits) / moneyScale);
      expect(live.equity?.toFixed(digits), `tick ${tick}`).toBe(
        (Number(expectedUnits + BigInt(equityOffset * moneyScale)) / moneyScale).toFixed(digits),
      );
    }
  });

  it('reuses the high-period index across account and mark updates and verifies each new baseline', () => {
    const terms = { calc_mode: 'cfd', profit_currency: 'USD', digits: 4, lot_divisor: 1, contract_size: 1 };
    const volumes = [0.1, 50, 20, 0.9, 99.9];
    const tickets = Array.from({ length: 1000 }, (_, i) => row(i, 'TESTCFD', i % 2 ? 'SELL' : 'BUY',
      volumes[i % volumes.length], (1_000_000 + i % 37) / 10_000, 0, terms));
    const metricsAt = (pnl: number) => resolveTradeAccountMetrics({ equity: 1000 + pnl, unrealizedPL: pnl });
    const initial = prepareAccountProfitBook(metricsAt(0), tickets, 'USD', 2);
    const group = initial!.symbols[0];
    expect(group.buy).toHaveProperty('period', 1000);
    expect(group.sell).toHaveProperty('period', 1000);
    expect(prepareAccountProfitBook({ ...metricsAt(0), equity: 2000 }, tickets, 'USD', 2)?.symbols[0].buy).toBe(group.buy);

    const cents = (i: number, close: number) => {
      const n = (close - 1_000_000 - i % 37) * (i % 2 ? -1 : 1) * Math.round(volumes[i % volumes.length] * 10);
      return Math.sign(n) * Math.floor((Math.abs(n) + 500) / 1000);
    };
    const mark = 1_000_502;
    const marked = tickets.map((ticket, i) => ({ ...ticket, price_current: mark / 10_000, profit: cents(i, mark) / 100 }));
    const total = marked.reduce((sum, _, i) => sum + cents(i, mark), 0) / 100;
    expect(prepareAccountProfitBook(metricsAt(0), marked, 'USD', 2)).toBeNull();
    const book = prepareAccountProfitBook(metricsAt(total), marked, 'USD', 2);
    expect(book?.symbols[0].buy).toBe(group.buy);
    expect(book?.symbols[0].sell).toBe(group.sell);
    const after = getLiveQuoteSequence();
    for (const close of [998_999, 999_500, 1_000_000, 1_000_499, 1_000_500, 1_000_999, 1_001_000, 1_001_500]) {
      setLiveQuote({ symbol: 'TESTCFD', bid: close / 10_000, ask: (close + 1) / 10_000, timestamp: quoteTime });
      const expected = marked.reduce((sum, _, i) => sum + cents(i, close + i % 2), 0) / 100;
      const live = computeLiveAccountMetricsFromAggregates(metricsAt(total), book, after, quoteTime);
      expect(live.floatingPnL).toBeCloseTo(expected, 8);
    }
    expect(prepareAccountProfitBook(metricsAt(total), [{ ...marked[0], hasBackendProfit: false }, ...marked.slice(1)], 'USD', 2)).toBeNull();
    const changed = [{ ...tickets[0], volume: 0.2 }, ...tickets.slice(1)];
    expect(prepareAccountProfitBook(metricsAt(0), changed, 'USD', 2)?.symbols[0].buy).not.toBe(group.buy);
  });

  it('holds the server baseline for stale or unprovable quote inputs', () => {
    const account = normalizeAccountMetrics(serverFrame());
    const baseline = applyHeldAccountDisplay(resolveTradeAccountMetrics(account), account);
    const book = prepareAccountProfitBook(baseline, valuationRows, account.currency, 2);
    expect(book).not.toBeNull();
    const after = getLiveQuoteSequence();
    for (const timestamp of [quoteTime - 31_000, quoteTime + 6_000, undefined]) {
      setLiveQuote({ symbol: 'EURUSD', bid: 1.10203, ask: 1.10223, timestamp });
      const held = computeLiveAccountMetricsFromAggregates(baseline, book, after, quoteTime);
      expect(held.equity).toBe(baseline.equity);
      expect(isAccountMetricStale(held, 'equity')).toBe(true);
    }
    expect(prepareAccountProfitBook(baseline, [
      { ...valuationRows[0], profit_currency: 'GBP' }, valuationRows[1],
    ], account.currency, 2)).toBeNull();
    expect(prepareAccountProfitBook(baseline, [
      { ...valuationRows[0], lot_divisor: undefined }, valuationRows[1],
    ], account.currency, 2)).toBeNull();
  });

  it('reuses live totals while rechecking freshness and the account baseline', () => {
    const account = normalizeAccountMetrics(serverFrame());
    const baseline = applyHeldAccountDisplay(resolveTradeAccountMetrics(account), account);
    const book = prepareAccountProfitBook(baseline, valuationRows, account.currency, 2);
    expect(book).not.toBeNull();
    const after = getLiveQuoteSequence();
    const quote = { symbol: 'EURUSD', bid: 1.10203, ask: 1.10223, timestamp: quoteTime };
    setLiveQuote(quote);
    const first = computeLiveAccountMetricsFromAggregates(baseline, book, after, quoteTime);
    setLiveQuote({ ...quote, bid: 1.10303 });
    const other = computeLiveAccountMetricsFromAggregates(baseline, book, after, quoteTime, first);
    expect(other.floatingPnL).not.toBe(first.floatingPnL);
    setLiveQuote(quote);
    expect(computeLiveAccountMetricsFromAggregates(baseline, book, after, quoteTime, other)).toBe(first);

    const expired = computeLiveAccountMetricsFromAggregates(baseline, book, after, quoteTime + 31_000, first);
    expect(isAccountMetricStale(expired, 'equity')).toBe(true);
    expect(expired.equity).toBe(baseline.equity);
    const rebased = { ...baseline, equity: baseline.equity! + 50 };
    const live = computeLiveAccountMetricsFromAggregates(rebased, book, after, quoteTime);
    expect(live.equity).toBeCloseTo(first.equity! + 50, 8);
  });

  it('keeps independent symbol deltas through expiry, invalidation, and a new authority sequence', () => {
    const metrics = resolveTradeAccountMetrics({ equity: 1000, unrealizedPL: 0 });
    const terms = { calc_mode: 'forex', profit_currency: 'USD', digits: 5, lot_divisor: 1 };
    const book = prepareAccountProfitBook(metrics, [
      row(1, 'EURUSD', 'BUY', 1, 1.1, 0, terms),
      row(2, 'GBPUSD', 'SELL', 1, 1.2, 0, terms),
    ], 'USD', 2);
    expect(book?.symbols).toHaveLength(2);
    const after = getLiveQuoteSequence();
    const tick = (symbol: string, bid: number, ask: number, timestamp = quoteTime) => {
      setLiveQuote({ symbol, bid, ask, timestamp });
    };
    const read = (time = quoteTime, sequence = after) =>
      computeLiveAccountMetricsFromAggregates(metrics, book, sequence, time);

    tick('EURUSD', 1.1001, 1.1002);
    tick('GBPUSD', 1.1997, 1.1998);
    expect(read().floatingPnL).toBe(30);
    tick('EURUSD', 1.1002, 1.1003, quoteTime + 6000);
    tick('GBPUSD', 1.1996, 1.1997);
    expect(isAccountMetricStale(read(), 'equity')).toBe(true);
    expect(read(quoteTime + 1001).floatingPnL).toBe(50);
    invalidateLiveQuote('EURUSD');
    expect(read().floatingPnL).toBe(30);
    const rebasedAfter = getLiveQuoteSequence();
    expect(read(quoteTime, rebasedAfter)).toBe(metrics);
    tick('EURUSD', 1.0999, 1.1);
    expect(read(quoteTime, rebasedAfter).floatingPnL).toBe(-10);
  });

  it('returns the same stale display across quotes without entering the symbol loop', () => {
    const valid = norm(frame({ publication_token: '10000000000000000001' }), null);
    const stale = norm(frame({ publication_token: '10000000000000000002', status: 'stale' }), valid);
    const metrics = applyHeldAccountDisplay(resolveTradeAccountMetrics(stale), stale);
    const book = prepareAccountProfitBook(metrics, valuationRows, 'USD', 2);
    expect(book).toBeNull();
    const source = createLiveAccountMetrics(stale, valuationRows);
    for (let i = 0; i < 20; i++) {
      setLiveQuote({ symbol: 'EURUSD', bid: 1.1, ask: 1.1001, timestamp: quoteTime });
      expect(source.getSnapshot()).toBe(source.display);
    }
  });

  it('a stale envelope holds the credit: a zero credit stays zero and is not unavailable', () => {
    const valid = norm(frame({ publication_token: '10000000000000000001', credit: 0 }), null);
    const stale = norm(frame({ publication_token: '10000000000000000002', status: 'stale', credit: 0 }), valid);
    const live = footer(stale);
    expect(live.credit).toBe(0);
    expect(live.envelopeStale).toBe(true);
  });

  it('keeps omitted metrics stale during partial recovery and clears explicitly unavailable figures', () => {
    const valid = norm(frame({ publication_token: '10000000000000000001', used_margin: 5000, free_margin: 994251.6, margin_level: 19985.03 }), null);
    const stale = norm(frame({ publication_token: '10000000000000000002', status: 'stale' }), valid);
    const recovered = normalizeAccountMetrics(
      { credit: 5, publication_token: '10000000000000000003' },
      stale,
      { scope: 'acct-1', partial: true },
    );
    const live = footer(recovered);
    expect(live).toMatchObject({
      envelopeStale: false, balance: 1000000, equity: 999251.6,
      margin: 5000, freeMargin: 994251.6, marginLevel: 19985.03, credit: 5,
    });
    expect(isAccountMetricStale(live, 'credit')).toBe(false);
    for (const key of ['balance', 'equity', 'margin', 'freeMargin', 'marginLevel'] as const) {
      expect(isAccountMetricStale(live, key)).toBe(true);
    }
    const refreshed = normalizeAccountMetrics(
      { balance: 1000001, equity: null, free_margin: null, publication_token: '10000000000000000004' },
      recovered,
      { scope: 'acct-1', partial: true },
    );
    const afterRefresh = footer(refreshed);
    expect(afterRefresh).toMatchObject({ balance: 1000001, equity: null, freeMargin: null, margin: 5000 });
    expect(isAccountMetricStale(afterRefresh, 'equity')).toBe(false);
    expect(isAccountMetricStale(afterRefresh, 'freeMargin')).toBe(false);
    expect(isAccountMetricStale(afterRefresh, 'margin')).toBe(true);
  });

  it('a held envelope keeps the last valid equity across quote changes', () => {
    const valid = norm(frame({ publication_token: '10000000000000000001' }), null);
    const stale = norm(
      frame({ publication_token: '10000000000000000002', status: 'stale' }),
      valid,
    );
    expect(footer(stale).equity as number).toBeCloseTo(999251.6, 6);
    setLiveQuote({ symbol: 'XAUUSD', bid: 3680, ask: 3680.2 });
    const moved = footer(stale);
    expect(moved.floatingPnL).toBe(-748.4);
    expect(moved.equity as number).toBeCloseTo(999251.6, 6);
    expect(moved.envelopeStale).toBe(true);
  });

  it('a held record without a scope never carries into a scoped account', () => {
    const unscoped = normalizeAccountMetrics(
      frame({ publication_token: '10000000000000000001', used_margin: 5000, free_margin: 994251.6, margin_level: 19985.03 }),
      null,
    );
    const scoped = normalizeAccountMetrics(
      frame({ publication_token: '20000000000000000001', status: 'stale' }),
      unscoped,
      { scope: 'account-B' },
    );
    const metrics = resolveTradeAccountMetrics(scoped);
    expect(metrics.margin).toBeNull();
    expect(metrics.freeMargin).toBeNull();
    expect(metrics.marginLevel).toBeNull();
    const live = computeLiveAccountMetricsFromAggregates(metrics, null, 0, 0);
    expect(live.margin).toBeNull();
  });
});
