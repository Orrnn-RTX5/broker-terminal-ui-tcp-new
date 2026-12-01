import { beforeEach, describe, expect, it } from 'vitest';
import { resolveTradeAccountMetrics } from '../components/BottomDock.trade';
import { computeLiveAccountMetricsFromAggregates, prepareAccountProfitBook } from './livePositionAggregates';
import { getLiveQuoteSequence, invalidateLiveQuote, resetLiveQuotesForTests, setLiveQuote } from './liveQuotes';

// Randomized property with a fixed seed. Operations: reprice (quote tick or invalidation), add and
// close (structural change: the book is rebuilt from the new positions array). After every operation
// the book's floating P/L and equity must equal (a) a book rebuilt from scratch and (b) a per-ticket
// reference. Money is in cents (digits 2). A ticket with volume k/100 and contract size 1 has profit
// (close - open) * k / 100 cents, so the reference rounds |dU * k| / 100 half away from zero.

interface Ticket {
  row: Record<string, unknown>;
  symbol: number;
  sell: boolean;
  open: number;
  lots: number;
}

const SYMBOLS = ['PROPA', 'PROPB', 'PROPC'];
const QUOTE_TIME = 1_800_000_000_000;
const SEED = 20261201;
const TRIALS = 30;
const STEPS = 80;

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeTicket(rand: () => number, id: number): Ticket {
  const symbol = Math.floor(rand() * SYMBOLS.length);
  const sell = rand() < 0.5;
  const k = 1 + Math.floor(rand() * 300);
  const openCents = 9000 + Math.floor(rand() * 2001);
  return {
    symbol,
    sell,
    open: openCents,
    lots: k,
    row: {
      id,
      symbol: SYMBOLS[symbol],
      side: sell ? 'SELL' : 'BUY',
      volume: k / 100,
      price_open: openCents / 100,
      price_current: openCents / 100,
      profit: 0,
      hasBackendProfit: true,
      hasBackendCurrentPrice: true,
      contractSize: 1,
      lot_divisor: 1,
      calc_mode: 'forex',
      profit_currency: 'USD',
      digits: 2,
      margin: 10,
      swap: 0,
      commission: 0,
    },
  };
}

const roundHalfAway = (value: number, divisor: number): number => {
  const magnitude = Math.floor((Math.abs(value) + divisor / 2) / divisor);
  return value < 0 ? -magnitude : magnitude;
};

describe('incremental account profit book', () => {
  beforeEach(() => resetLiveQuotesForTests());

  it('equals a full rebuild and the per-ticket reference over seeded reprice, add and close sequences', () => {
    const rand = makeRng(SEED);
    let checks = 0;
    for (let trial = 0; trial < TRIALS; trial++) {
      resetLiveQuotesForTests();
      let nextId = 1;
      let tickets: Ticket[] = Array.from({ length: 1 + Math.floor(rand() * 30) }, () => makeTicket(rand, nextId++));
      const metrics = resolveTradeAccountMetrics({ equity: 1000, unrealizedPL: 0 });
      const after = getLiveQuoteSequence();
      let book = prepareAccountProfitBook(metrics, tickets.map((t) => t.row), 'USD', 2);
      expect(book, `trial ${trial} initial`).not.toBeNull();
      // Latest cents bid/ask per symbol; undefined when no valid quote is held.
      const quotes: Array<{ bid: number; ask: number } | undefined> = SYMBOLS.map(() => undefined);

      for (let step = 0; step < STEPS; step++) {
        const op = rand();
        let kind: string;
        if (op < 0.6 || tickets.length === 0) {
          kind = 'reprice';
          const symbol = Math.floor(rand() * SYMBOLS.length);
          if (rand() < 0.1) {
            invalidateLiveQuote(SYMBOLS[symbol]);
            quotes[symbol] = undefined;
          } else {
            const bid = 9000 + Math.floor(rand() * 2001);
            const ask = bid + 1 + Math.floor(rand() * 3);
            setLiveQuote({ symbol: SYMBOLS[symbol], bid: bid / 100, ask: ask / 100, timestamp: QUOTE_TIME });
            quotes[symbol] = { bid, ask };
          }
          // The incremental book is carried across reprice steps.
        } else if (op < 0.8 || tickets.length === 1) {
          kind = 'add';
          tickets = [...tickets, makeTicket(rand, nextId++)];
          book = prepareAccountProfitBook(metrics, tickets.map((t) => t.row), 'USD', 2);
        } else {
          kind = 'close';
          const index = Math.floor(rand() * tickets.length);
          tickets = tickets.filter((_, i) => i !== index);
          book = prepareAccountProfitBook(metrics, tickets.map((t) => t.row), 'USD', 2);
        }
        expect(book, `trial ${trial} step ${step} ${kind}`).not.toBeNull();

        const incremental = computeLiveAccountMetricsFromAggregates(metrics, book, after, QUOTE_TIME);
        const fresh = prepareAccountProfitBook(metrics, tickets.map((t) => t.row), 'USD', 2);
        const full = computeLiveAccountMetricsFromAggregates(metrics, fresh, after, QUOTE_TIME);

        let reference = 0;
        for (const t of tickets) {
          const quote = quotes[t.symbol];
          if (!quote) continue;
          const close = t.sell ? quote.ask : quote.bid;
          const delta = t.sell ? t.open - close : close - t.open;
          reference += roundHalfAway(delta * t.lots, 100);
        }
        const label = `trial ${trial} step ${step} (${kind})`;
        expect(incremental.floatingPnL, label).toBe(full.floatingPnL);
        expect(incremental.equity, label).toBe(full.equity);
        expect(incremental.floatingPnL, label).toBe(reference / 100);
        checks++;
      }
    }
    expect(checks).toBe(TRIALS * STEPS);
  });
});
