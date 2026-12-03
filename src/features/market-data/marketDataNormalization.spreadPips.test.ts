import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { commitBrokerAccountSessionScope } from '../../services/brokerSession';
import {
  registerDailyChangePriceModes,
  resetDailyChangePriceModeRegistryForTests,
} from '../../services/dailyChangePriceModeRegistry';
import { flushLiveTicks, resetLiveMarketDataSession } from '../../services/liveTickDispatcher';
import { useAppStore } from '../../store/useAppStore';
import {
  getSpreadPips,
  normalizeInstrument,
  normalizeOrderBook,
  normalizeTick,
  upsertInstrumentTickSnapshots,
} from './marketDataNormalization';
import { applySpreadMarkupToOrderBook } from './useLiveOrderBook';

describe('order book spread pips come from broker digits only (TERM-DIGITS-WL)', () => {
  beforeEach(() => {
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.test',
    });
    resetDailyChangePriceModeRegistryForTests();
  });

  afterEach(() => {
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    resetDailyChangePriceModeRegistryForTests();
  });

  it('returns null instead of guessing a pip factor from a familiar symbol name', () => {
    for (const symbol of ['USDJPY', 'XAUUSD', 'BTCUSD', 'EURUSD']) {
      expect(getSpreadPips(symbol, 0.02)).toBeNull();
    }
    const book = normalizeOrderBook({
      symbol: 'USDJPY',
      bids: [[150.1, 1]],
      asks: [[150.12, 1]],
    });
    expect(book?.spread).toBeCloseTo(0.02, 10);
    expect(book?.spreadPips).toBeNull();
  });

  it('uses registered catalog digits first, then caller-provided instrument digits', () => {
    expect(registerDailyChangePriceModes([{ symbol: 'USDJPY', digits: 3 }])).toBe(true);
    // Catalog 3 digits wins over the caller's 5; shared pip rule: 3 -> 0.01.
    expect(getSpreadPips('usdjpy', 0.02, 5)).toBeCloseTo(2, 10);
    expect(getSpreadPips('UNREGISTERED', 0.0002, 5)).toBeCloseTo(2, 10);
    expect(getSpreadPips('UNREGISTERED', 2, 0)).toBe(2);
    const book = normalizeOrderBook({ symbol: 'USDJPY', bids: [[150.1, 1]], asks: [[150.12, 1]] });
    expect(book?.spreadPips).toBeCloseTo(2, 10);
  });

  it('derives widened depth spread pips from the markup entry digits', () => {
    const map = new Map([['EURUSD', { points: 5, tickSize: 0.00001, digits: 5 }]]);
    const widened = applySpreadMarkupToOrderBook({
      symbol: 'EURUSD',
      bids: [{ price: 1.1, volume: 1, total: 1 }],
      asks: [{ price: 1.10012, volume: 1, total: 1 }],
      spread: 0.00012,
      spreadPips: null,
      timestamp: 1,
    }, map);
    expect(widened?.spread).toBe(0.00017);
    expect(widened?.spreadPips).toBeCloseTo(1.7, 10);
  });

  it('normalizes entry-list depth payloads (entries/levels with FIX entry_type or side) and top-of-book sizes', () => {
    const fromEntries = normalizeOrderBook({
      symbol: 'XAUUSD',
      entries: [
        { entry_type: '0', price: 3897.83, size: 150 },
        { entry_type: '0', price: 3897.82, size: 250 },
        { entry_type: '1', price: 3897.98, size: 120 },
        { entry_type: '1', price: 3897.99, size: 300 },
      ],
    });
    expect(fromEntries?.bids.map((b) => ({ price: b.price, volume: b.volume }))).toEqual([
      { price: 3897.83, volume: 150 },
      { price: 3897.82, volume: 250 },
    ]);
    expect(fromEntries?.asks.map((a) => ({ price: a.price, volume: a.volume }))).toEqual([
      { price: 3897.98, volume: 120 },
      { price: 3897.99, volume: 300 },
    ]);

    const fromTop = normalizeOrderBook({
      symbol: 'XAUUSD',
      top: {
        bid: '3897.83',
        ask: '3897.98',
        bid_size: '75',
        ask_size: '90',
      },
    });
    expect(fromTop?.bids[0]).toMatchObject({ price: 3897.83, volume: 75 });
    expect(fromTop?.asks[0]).toMatchObject({ price: 3897.98, volume: 90 });
  });

  it('extracts positive bidVolume and askVolume in normalizeTick', () => {
    const tick = normalizeTick({
      symbol: 'XAUUSD',
      bid: 3897.83,
      ask: 3897.98,
      bid_size: 125,
      ask_size: 80,
      timestamp: 1700000000000,
    });
    expect(tick?.bidVolume).toBe(125);
    expect(tick?.askVolume).toBe(80);
  });

  it('preserves REST /api/v2/quotes session open, previous_close, and Bid/Ask extremes through upsertInstrumentTickSnapshots (BUG-0151)', () => {
    resetLiveMarketDataSession();
    const instrument = normalizeInstrument({
      symbol: 'XAUUSD',
      digits: 2,
      bid: 4150.16,
      ask: 4150.46,
      daily_open: 4274.42,
      previous_close: 4272.74,
      session: {
        high_bid: 4277.01,
        low_bid: 4140.53,
        high_ask: 4283.46,
        low_ask: 4140.87,
      },
      timestamp: 1700000000000,
    });
    expect(instrument).not.toBeNull();
    upsertInstrumentTickSnapshots([instrument!]);
    flushLiveTicks();

    expect(useAppStore.getState().ticks.XAUUSD).toMatchObject({
      bid: 4150.16,
      ask: 4150.46,
      open: 4274.42,
      close: 4272.74,
      bidHigh: 4277.01,
      bidLow: 4140.53,
      askHigh: 4283.46,
      askLow: 4140.87,
    });
  });

  it('merges timestamp-less catalog session metadata onto an existing websocket tick without overwriting bid, ask, timestamp, or sourceTimestamp', () => {
    resetLiveMarketDataSession();
    const wsTimestamp = 1_788_250_050_000;
    const wsSourceTimestamp = 1_788_250_045_000;
    useAppStore.getState().setTick('XAUUSD', {
      symbol: 'XAUUSD',
      bid: 4199.5,
      ask: 4199.8,
      spread: 0.3,
      timestamp: wsTimestamp,
      sourceTimestamp: wsSourceTimestamp,
    });

    const instrument = normalizeInstrument({
      symbol: 'XAUUSD',
      digits: 2,
      bid: 4150.16,
      ask: 4150.46,
      daily_open: 4274.42,
      previous_close: 4272.74,
      high_24h: 4280.1,
      low_24h: 4140.0,
      session: {
        high_bid: 4277.01,
        low_bid: 4140.53,
        high_ask: 4283.46,
        low_ask: 4140.87,
      },
    });
    expect(instrument).not.toBeNull();
    upsertInstrumentTickSnapshots([instrument!]);
    flushLiveTicks();

    const stored = useAppStore.getState().ticks.XAUUSD;
    expect(stored).toMatchObject({
      symbol: 'XAUUSD',
      bid: 4199.5,
      ask: 4199.8,
      spread: 0.3,
      timestamp: wsTimestamp,
      sourceTimestamp: wsSourceTimestamp,
      open: 4274.42,
      close: 4272.74,
      high24h: 4280.1,
      low24h: 4140.0,
      bidHigh: 4277.01,
      bidLow: 4140.53,
      askHigh: 4283.46,
      askLow: 4140.87,
    });
    expect(stored.dailyChangeInput?.previousClose).toBe(4272.74);
  });
});
