// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const workerMocks = vi.hoisted(() => ({
  aggregateSymbols: vi.fn(),
}));
vi.mock('../services/aggregationWorkerManager', () => ({
  cancelPendingAggregations: vi.fn(),
  getWorkerManager: () => workerMocks,
}));

import {
  appendBoundedTick,
  areMarketTicksIdentical,
  MARKET_TICK_BUFFER_LIMIT,
  useMarketDataStore,
  type Tick as MarketTick,
} from './useMarketDataStore';
import {
  resolveTickFromLookup,
  selectTickCount,
  useAppStore,
  type Tick as AppTick,
} from './useAppStore';
import {
  enqueueLiveTick,
  resetLiveTickDispatcherForTests,
} from '../services/liveTickDispatcher';

const marketTick = (timestamp: number, overrides: Partial<MarketTick> = {}): MarketTick => ({
  symbol: 'XAUUSD',
  bid: 2_500,
  ask: 2_500.2,
  spread: 0.2,
  timestamp,
  sourceTimestamp: timestamp,
  lp: 'test',
  volume: 1,
  ...overrides,
});

const appTick = (timestamp: number, overrides: Partial<AppTick> = {}): AppTick => ({
  symbol: 'XAUUSD',
  bid: 2_500,
  ask: 2_500.2,
  spread: 0.2,
  timestamp,
  ...overrides,
});

describe('live tick store pressure guards', () => {
  beforeEach(() => {
    resetLiveTickDispatcherForTests();
    workerMocks.aggregateSymbols.mockReset();
    useMarketDataStore.getState().clearAllData();
    useAppStore.setState({ ticks: {}, tickLookup: {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('recognizes only fully identical market payloads as duplicates', () => {
    const original = marketTick(1_000);

    expect(areMarketTicksIdentical(original, { ...original })).toBe(true);
    expect(areMarketTicksIdentical(original, marketTick(1_001))).toBe(false);
    expect(areMarketTicksIdentical(original, marketTick(1_000, { volume: 2 }))).toBe(false);
  });

  it('does not publish or append an identical replay', () => {
    const tick = marketTick(1_000);
    useMarketDataStore.getState().updateTick('XAUUSD', tick, { syncAppStore: false });
    const snapshot = useMarketDataStore.getState();
    let notifications = 0;
    const unsubscribe = useMarketDataStore.subscribe(() => {
      notifications += 1;
    });

    useMarketDataStore.getState().updateTick('XAUUSD', { ...tick }, { syncAppStore: false });

    expect(useMarketDataStore.getState()).toBe(snapshot);
    expect(useMarketDataStore.getState().symbolData.XAUUSD.tickBuffer).toHaveLength(1);
    expect(notifications).toBe(0);
    unsubscribe();
  });

  it('retains newer same-price ticks for freshness and ordered history', () => {
    useMarketDataStore.getState().updateTick('XAUUSD', marketTick(1_000), { syncAppStore: false });
    useMarketDataStore.getState().updateTick('XAUUSD', marketTick(1_001), { syncAppStore: false });

    const data = useMarketDataStore.getState().symbolData.XAUUSD;
    expect(data.currentTick?.timestamp).toBe(1_001);
    expect(data.tickBuffer.map((tick) => tick.timestamp)).toEqual([1_000, 1_001]);
  });

  it('preserves chronological order while enforcing the buffer cap', () => {
    const bounded = [1, 2, 3, 4].reduce<MarketTick[]>(
      (ticks, timestamp) => appendBoundedTick(ticks, marketTick(timestamp), 3),
      [],
    );

    expect(bounded.map((tick) => tick.timestamp)).toEqual([2, 3, 4]);
  });

  it('rejects stale source events and replaces equal-time corrections in both stores', () => {
    const now = Date.now();
    const older = marketTick(now - 2, { bid: 100, ask: 100.2, sourceTimestamp: now - 2 });
    const newer = marketTick(now, { bid: 101, ask: 101.2, sourceTimestamp: now });
    useMarketDataStore.getState().updateTick('XAUUSD', older, { syncAppStore: false });
    useMarketDataStore.getState().updateTick('XAUUSD', newer, { syncAppStore: false });
    useAppStore.getState().setTick('XAUUSD', older);
    useAppStore.getState().setTick('XAUUSD', newer);

    const stale = marketTick(now + 10_000, {
      bid: 999,
      ask: 999.2,
      sourceTimestamp: now - 1,
    });
    useMarketDataStore.getState().updateTicksBatch([['XAUUSD', stale]], { syncAppStore: false });
    useAppStore.getState().setTicksBatch([['XAUUSD', stale]]);
    expect(useMarketDataStore.getState().symbolData.XAUUSD.currentTick?.bid).toBe(101);
    expect(useAppStore.getState().ticks.XAUUSD.bid).toBe(101);

    const correction = marketTick(now + 20_000, {
      bid: 99,
      ask: 99.2,
      sourceTimestamp: now,
      volume: 7,
      lp: 'corrected-lp',
    });
    workerMocks.aggregateSymbols.mockClear();
    useMarketDataStore.getState().updateTicksBatch([['XAUUSD', correction]], { syncAppStore: false });
    useAppStore.getState().setTicksBatch([['XAUUSD', correction]]);

    const market = useMarketDataStore.getState().symbolData.XAUUSD;
    const app = useAppStore.getState().ticks.XAUUSD;
    expect(market.tickBuffer).toHaveLength(2);
    expect(market.tickBuffer.map(item => item.sourceTimestamp)).toEqual([now - 2, now]);
    expect(market.currentTick).toMatchObject({ bid: 99, volume: 7, lp: 'corrected-lp' });
    expect(app).toMatchObject({ bid: 99, volume: 7, lp: 'corrected-lp' });
    expect(app.prevBid).toBe(100);
    expect(app.bidDirection).toBe('down');
    expect(workerMocks.aggregateSymbols).toHaveBeenCalledTimes(1);
  });

  it('carries session Bid/Ask ranges across sparse price frames', () => {
    useAppStore.getState().setTicksBatch([['XAUUSD', appTick(1_000, {
      bidHigh: 2_510,
      bidLow: 2_490,
      askHigh: 2_510.4,
      askLow: 2_490.3,
    })]]);
    useAppStore.getState().setTicksBatch([['XAUUSD', appTick(1_001, { bid: 2_501, ask: 2_501.2 })]]);

    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({
      bid: 2_501,
      bidHigh: 2_510,
      bidLow: 2_490,
      askHigh: 2_510.4,
      askLow: 2_490.3,
    });

    useAppStore.getState().setTicksBatch([['XAUUSD', appTick(1_002, { bidHigh: 2_520 })]]);
    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({ bidHigh: 2_520, askHigh: 2_510.4 });
  });

  it('keeps opaque suffix lookups exact while each contract retains its freshest tick', () => {
    useAppStore.getState().setTicksBatch([
      ['XAUUSD.raw', appTick(100, { symbol: 'XAUUSD.raw' })],
      ['XAUUSD.pro', appTick(100, { symbol: 'XAUUSD.pro' })],
    ]);
    expect(resolveTickFromLookup(
      useAppStore.getState().ticks,
      useAppStore.getState().tickLookup,
      'XAUUSD',
    )).toBeUndefined();
    expect(resolveTickFromLookup(
      useAppStore.getState().ticks,
      useAppStore.getState().tickLookup,
      'XAUUSD.raw',
    )?.timestamp).toBe(100);
    expect(resolveTickFromLookup(
      useAppStore.getState().ticks,
      useAppStore.getState().tickLookup,
      'XAUUSD.pro',
    )?.timestamp).toBe(100);

    useAppStore.getState().setTick('XAUUSD.pro', appTick(101, { symbol: 'XAUUSD.pro' }));
    useAppStore.getState().setTick('XAUUSD.raw', appTick(102, { symbol: 'XAUUSD.raw' }));
    expect(resolveTickFromLookup(
      useAppStore.getState().ticks,
      useAppStore.getState().tickLookup,
      'XAUUSD',
    )).toBeUndefined();
    expect(resolveTickFromLookup(
      useAppStore.getState().ticks,
      useAppStore.getState().tickLookup,
      'XAUUSD.raw',
    )?.timestamp).toBe(102);
    expect(resolveTickFromLookup(
      useAppStore.getState().ticks,
      useAppStore.getState().tickLookup,
      'XAUUSD.pro',
    )?.timestamp).toBe(101);
  });

  it('keeps the alias lookup reference stable on ordinary freshness updates', () => {
    useAppStore.getState().setTick('XAUUSD', appTick(1_000));
    const lookup = useAppStore.getState().tickLookup;
    const count = selectTickCount(useAppStore.getState());

    useAppStore.getState().setTick('XAUUSD', appTick(1_001));

    expect(useAppStore.getState().tickLookup).toBe(lookup);
    expect(useAppStore.getState().ticks.XAUUSD.timestamp).toBe(1_001);
    expect(selectTickCount(useAppStore.getState())).toBe(count);
  });

  it('publishes a complete catalog batch without mutating a previous lookup or accepting stale source data', () => {
    useAppStore.getState().setTick('XAUUSD.raw', appTick(100, {
      symbol: 'XAUUSD.raw', sourceTimestamp: 100, bid: 100, ask: 101,
    }));
    const previous = useAppStore.getState();
    Object.freeze(previous.tickLookup);
    Object.freeze(previous.ticks);
    const catalog = Array.from({ length: 701 }, (_, index) => {
      const symbol = `CATALOG${index}.raw`;
      return [symbol, appTick(200, { symbol, sourceTimestamp: 200 })] as const;
    });
    const published = vi.fn();
    const unsubscribe = useAppStore.subscribe(published);

    useAppStore.getState().setTicksBatch([
      ['XAUUSD.raw', appTick(150, { symbol: 'XAUUSD.raw', sourceTimestamp: 150, bid: 110, ask: 111 })],
      ...catalog,
      ['CATALOG700.raw', appTick(300, { symbol: 'CATALOG700.raw', sourceTimestamp: 199, bid: 999, ask: 1000 })],
    ]);

    unsubscribe();
    const next = useAppStore.getState();
    expect(published).toHaveBeenCalledOnce();
    expect(next.tickLookup).not.toBe(previous.tickLookup);
    expect(previous.tickLookup).toEqual({ 'XAUUSD.RAW': 'XAUUSD.raw', XAUUSD: 'XAUUSD.raw' });
    expect(previous.ticks['XAUUSD.raw'].bid).toBe(100);
    expect(Object.keys(next.ticks)).toHaveLength(702);
    expect(next.ticks['XAUUSD.raw']).toMatchObject({ bid: 110, prevBid: 100, bidDirection: 'up' });
    for (const [symbol] of catalog) {
      expect(resolveTickFromLookup(next.ticks, next.tickLookup, symbol.toUpperCase()))
        .toMatchObject({ symbol, sourceTimestamp: 200, bid: 2500 });
      expect(resolveTickFromLookup(next.ticks, next.tickLookup, symbol.split('.')[0])).toBeUndefined();
    }
  });

  it('retains Daily Change when a sparse price-only tick stays in the same UTC quote day', () => {
    const firstQuoteTime = Date.UTC(2026, 8, 28, 10, 0, 0);
    const sparseQuoteTime = Date.UTC(2026, 8, 28, 10, 0, 1);
    useAppStore.getState().setTick('XAUUSD', appTick(firstQuoteTime, {
      sourceTimestamp: firstQuoteTime,
      lp: 'Prime LP',
      volume: 321,
      dailyChange: 1.25,
      last: 2_500.1,
      open: 2_480,
      close: 2_490,
      digits: 2,
    }));

    useAppStore.getState().setTick('XAUUSD', appTick(sparseQuoteTime, {
      sourceTimestamp: sparseQuoteTime,
      bid: 2_501,
      ask: 2_501.2,
    }));

    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({
      bid: 2_501,
      ask: 2_501.2,
      lp: 'Prime LP',
      volume: 321,
      last: 2_500.1,
      lastSourceTimestamp: firstQuoteTime,
      open: 2_480,
      close: 2_490,
      digits: 2,
      dailyChange: 1.25,
      sourceTimestamp: sparseQuoteTime,
    });
  });

  it('keeps the newest price and same-day Daily Change when one AppStore batch coalesces full then sparse ticks', () => {
    const fullQuoteTime = Date.UTC(2026, 8, 28, 10, 0, 0);
    const sparseQuoteTime = Date.UTC(2026, 8, 28, 10, 0, 1);

    useAppStore.getState().setTicksBatch([
      ['XAUUSD', appTick(fullQuoteTime, {
        sourceTimestamp: fullQuoteTime,
        bid: 2_500,
        ask: 2_500.2,
        dailyChange: 1.25,
      })],
      ['XAUUSD', appTick(sparseQuoteTime, {
        sourceTimestamp: sparseQuoteTime,
        bid: 2_501,
        ask: 2_501.2,
      })],
    ]);

    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({
      bid: 2_501,
      ask: 2_501.2,
      sourceTimestamp: sparseQuoteTime,
      dailyChange: 1.25,
    });
  });

  it('uses the freshest authoritative same-day Daily Change in a coalesced AppStore batch', () => {
    const firstFullTime = Date.UTC(2026, 8, 28, 10, 0, 0);
    const latestFullTime = Date.UTC(2026, 8, 28, 10, 0, 1);
    const sparseQuoteTime = Date.UTC(2026, 8, 28, 10, 0, 2);
    useAppStore.getState().setTick('XAUUSD', appTick(firstFullTime - 1, {
      sourceTimestamp: firstFullTime - 1,
      dailyChange: -9,
    }));

    useAppStore.getState().setTicksBatch([
      ['XAUUSD', appTick(firstFullTime, {
        sourceTimestamp: firstFullTime,
        dailyChange: 1.25,
      })],
      ['XAUUSD', appTick(latestFullTime, {
        sourceTimestamp: latestFullTime,
        dailyChange: 1.5,
      })],
      ['XAUUSD', appTick(sparseQuoteTime, {
        sourceTimestamp: sparseQuoteTime,
        bid: 2_502,
        ask: 2_502.2,
      })],
    ]);

    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({
      bid: 2_502,
      sourceTimestamp: sparseQuoteTime,
      dailyChange: 1.5,
    });
  });

  it('accepts Daily Change from a delayed same-day full tick without regressing the selected AppStore quote', () => {
    const fullQuoteTime = Date.UTC(2026, 8, 28, 10, 0, 0);
    const sparseQuoteTime = Date.UTC(2026, 8, 28, 10, 0, 2);
    useAppStore.getState().setTick('XAUUSD', appTick(sparseQuoteTime, {
      sourceTimestamp: sparseQuoteTime,
      bid: 2_502,
      ask: 2_502.2,
      lp: 'current-lp',
      volume: 22,
    }));

    useAppStore.getState().setTick('XAUUSD', appTick(fullQuoteTime, {
      sourceTimestamp: fullQuoteTime,
      bid: 2_500,
      ask: 2_500.2,
      lp: 'stale-lp',
      volume: 10,
      dailyChange: 1.25,
    }));

    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({
      bid: 2_502,
      ask: 2_502.2,
      sourceTimestamp: sparseQuoteTime,
      lp: 'current-lp',
      volume: 22,
      dailyChange: 1.25,
      dailyChangeSourceTimestamp: fullQuoteTime,
    });
  });

  it('rejects Daily Change from a delayed full tick in an earlier UTC quote day', () => {
    const previousDayTime = Date.UTC(2026, 8, 28, 23, 59, 59);
    const nextDayTime = Date.UTC(2026, 8, 29, 0, 0, 1);
    useAppStore.getState().setTick('XAUUSD', appTick(nextDayTime, {
      sourceTimestamp: nextDayTime,
      bid: 2_501,
      ask: 2_501.2,
    }));

    useAppStore.getState().setTick('XAUUSD', appTick(previousDayTime, {
      sourceTimestamp: previousDayTime,
      dailyChange: 1.25,
      last: 2_500.1,
    }));

    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({
      bid: 2_501,
      ask: 2_501.2,
      sourceTimestamp: nextDayTime,
    });
    expect(useAppStore.getState().ticks.XAUUSD.dailyChange).toBeUndefined();
    expect(useAppStore.getState().ticks.XAUUSD.dailyChangeSourceTimestamp).toBeUndefined();
  });

  it('keeps the latest finite percentage authority across reverse AppStore arrivals', () => {
    const oldestFullTime = Date.UTC(2026, 8, 28, 10, 0, 0);
    const firstFullTime = Date.UTC(2026, 8, 28, 10, 0, 1);
    const latestFullTime = Date.UTC(2026, 8, 28, 10, 0, 2);
    const sparseQuoteTime = Date.UTC(2026, 8, 28, 10, 0, 3);
    useAppStore.getState().setTick('XAUUSD', appTick(sparseQuoteTime, {
      sourceTimestamp: sparseQuoteTime,
      bid: 2_503,
      ask: 2_503.2,
    }));

    useAppStore.getState().setTick('XAUUSD', appTick(firstFullTime, {
      sourceTimestamp: firstFullTime,
      dailyChange: 1.25,
    }));
    useAppStore.getState().setTick('XAUUSD', appTick(latestFullTime, {
      sourceTimestamp: latestFullTime,
      dailyChange: 1.5,
    }));
    useAppStore.getState().setTick('XAUUSD', appTick(oldestFullTime, {
      sourceTimestamp: oldestFullTime,
      dailyChange: 9,
    }));

    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({
      bid: 2_503,
      sourceTimestamp: sparseQuoteTime,
      dailyChange: 1.5,
      dailyChangeSourceTimestamp: latestFullTime,
    });
  });

  it('does not carry an earlier-day batch percentage onto the newest AppStore quote', () => {
    const previousDayTime = Date.UTC(2026, 8, 28, 23, 59, 59);
    const nextDayTime = Date.UTC(2026, 8, 29, 0, 0, 1);

    useAppStore.getState().setTicksBatch([
      ['XAUUSD', appTick(previousDayTime, {
        sourceTimestamp: previousDayTime,
        dailyChange: 1.25,
      })],
      ['XAUUSD', appTick(nextDayTime, {
        sourceTimestamp: nextDayTime,
        bid: 2_501,
        ask: 2_501.2,
      })],
    ]);

    expect(useAppStore.getState().ticks.XAUUSD.sourceTimestamp).toBe(nextDayTime);
    expect(useAppStore.getState().ticks.XAUUSD.dailyChange).toBeUndefined();
  });

  it('clears an omitted Daily Change when the authoritative quote day rolls over', () => {
    const previousDayTime = Date.UTC(2026, 8, 28, 23, 59, 59);
    const nextDayTime = Date.UTC(2026, 8, 29, 0, 0, 1);
    useAppStore.getState().setTick('XAUUSD', appTick(previousDayTime, {
      sourceTimestamp: previousDayTime,
      dailyChange: 1.25,
    }));

    useAppStore.getState().setTick('XAUUSD', appTick(nextDayTime, {
      sourceTimestamp: nextDayTime,
      bid: 2_501,
      ask: 2_501.2,
    }));

    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({
      bid: 2_501,
      ask: 2_501.2,
      sourceTimestamp: nextDayTime,
    });
    expect(useAppStore.getState().ticks.XAUUSD.dailyChange).toBeUndefined();
    expect(useAppStore.getState().ticks.XAUUSD.last).toBeUndefined();
    expect(useAppStore.getState().ticks.XAUUSD.lastSourceTimestamp).toBeUndefined();
  });

  it('publishes five full-buffer live ticks once per store in one animation frame', () => {
    const symbols = ['XAUUSD.raw', 'EURUSD', 'GBPUSD', 'USDJPY', 'BTCUSD'];
    const seededAt = Date.now();
    const symbolData = Object.fromEntries(symbols.map((symbol, symbolIndex) => {
      const tickBuffer = Array.from({ length: MARKET_TICK_BUFFER_LIMIT }, (_, index) => (
        marketTick(index + 1, {
          symbol,
          bid: 2_500 + symbolIndex,
          ask: 2_500.2 + symbolIndex,
        })
      ));

      return [symbol, {
        currentTick: tickBuffer[tickBuffer.length - 1],
        previousTick: tickBuffer[tickBuffer.length - 2],
        stats: {
          symbol,
          currentPrice: 2_500 + symbolIndex,
          high24h: 2_501 + symbolIndex,
          low24h: 2_499 + symbolIndex,
          change24h: 0,
          changePercent24h: 0,
          volume24h: MARKET_TICK_BUFFER_LIMIT,
          vwap: 2_500 + symbolIndex,
          sma20: 2_500 + symbolIndex,
          ema20: 2_500 + symbolIndex,
          lastUpdate: seededAt,
        },
        ohlcv1m: [],
        ohlcv5m: [],
        ohlcv15m: [],
        ohlcv1h: [],
        tickBuffer,
        lastAggregation: seededAt,
      }];
    }));

    useMarketDataStore.setState({
      symbolData: symbolData as ReturnType<typeof useMarketDataStore.getState>['symbolData'],
      subscribedSymbols: new Set(symbols),
    });
    useAppStore.setState({
      ticks: Object.fromEntries(symbols.map((symbol) => [
        symbol,
        appTick(MARKET_TICK_BUFFER_LIMIT, { symbol }),
      ])),
      tickLookup: {},
    });

    let animationFrame: FrameRequestCallback | undefined;
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
      animationFrame = callback;
      return 1;
    }));

    let marketPublications = 0;
    let appPublications = 0;
    const unsubscribeMarket = useMarketDataStore.subscribe(() => { marketPublications += 1; });
    const unsubscribeApp = useAppStore.subscribe(() => { appPublications += 1; });

    symbols.forEach((symbol, symbolIndex) => {
      enqueueLiveTick(symbol, marketTick(MARKET_TICK_BUFFER_LIMIT + 1, {
        symbol,
        bid: 2_501 + symbolIndex,
        ask: 2_501.2 + symbolIndex,
      }));
    });
    // The dispatcher keeps only the latest XAUUSD.raw event in this frame.
    enqueueLiveTick('XAUUSD.raw', marketTick(MARKET_TICK_BUFFER_LIMIT + 2, {
      symbol: 'XAUUSD.raw',
      bid: 2_502,
      ask: 2_502.2,
    }));

    expect(animationFrame).toBeTypeOf('function');
    animationFrame?.(seededAt);

    expect(marketPublications).toBe(1);
    expect(appPublications).toBe(1);

    symbols.forEach((symbol) => {
      const data = useMarketDataStore.getState().symbolData[symbol];
      const expectedTimestamp = symbol === 'XAUUSD.raw'
        ? MARKET_TICK_BUFFER_LIMIT + 2
        : MARKET_TICK_BUFFER_LIMIT + 1;
      expect(data.tickBuffer).toHaveLength(MARKET_TICK_BUFFER_LIMIT);
      expect(data.tickBuffer[0].timestamp).toBe(2);
      expect(data.tickBuffer.at(-1)?.timestamp).toBe(expectedTimestamp);
      expect(data.currentTick?.timestamp).toBe(expectedTimestamp);
      expect(useAppStore.getState().ticks[symbol].timestamp).toBe(expectedTimestamp);
    });

    expect(resolveTickFromLookup(
      useAppStore.getState().ticks,
      useAppStore.getState().tickLookup,
      'XAUUSD',
    )).toBeUndefined();
    expect(resolveTickFromLookup(
      useAppStore.getState().ticks,
      useAppStore.getState().tickLookup,
      'XAUUSD.raw',
    )?.timestamp).toBe(MARKET_TICK_BUFFER_LIMIT + 2);

    unsubscribeMarket();
    unsubscribeApp();
  });

  it('preserves server open/close and widens Bid/Ask session extremes monotonically across ticks (BUG-0151)', () => {
    const dayTs = Date.UTC(2026, 8, 28, 10, 0, 0);
    useAppStore.getState().setTicksBatch([['EURUSD', appTick(dayTs, {
      symbol: 'EURUSD',
      sourceTimestamp: dayTs,
      bid: 1.085,
      ask: 1.0852,
      open: 1.082,
      close: 1.0815,
      bidHigh: 1.087,
      bidLow: 1.080,
      askHigh: 1.0872,
      askLow: 1.0802,
    })]]);

    useAppStore.getState().setTicksBatch([['EURUSD', appTick(dayTs + 1_000, {
      symbol: 'EURUSD',
      sourceTimestamp: dayTs + 1_000,
      bid: 1.088,
      ask: 1.0884,
      bidHigh: 1.088,
      bidLow: 1.084,
      askHigh: 1.0884,
      askLow: 1.0842,
    })]]);

    expect(useAppStore.getState().ticks.EURUSD).toMatchObject({
      open: 1.082,
      close: 1.0815,
      bidHigh: 1.088,
      bidLow: 1.080,
      askHigh: 1.0884,
      askLow: 1.0802,
    });
  });
});
