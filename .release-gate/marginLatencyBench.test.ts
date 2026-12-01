// Round-3 margin latency harness. One process per section (env MARGIN_SECTION selects it).
// Each section sets up its own state, runs a warm-up, then times batches: one clock read per batch,
// each batch of batchOps operations lasting at least ~1 ms, so the ~13 us clock read is amortized.
// Output: one [MARGIN_BENCH] line with p50/p95 of the per-operation batch means (ns).
import { describe, expect, it } from 'vitest';
import * as liveQuotes from '@/services/liveQuotes';
import * as liveAgg from '@/services/livePositionAggregates';
import * as useLiveMetricsMod from '@/hooks/useLiveAccountMetrics';
import * as tradeDock from '@/components/BottomDock.trade';
import * as accountMetricsMod from '@/services/accountMetrics';

const SYMS = ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD'] as const;
const BASE_BIDS = [1.1, 1.25, 150.0, 2600.0];
const QUOTE_TIME = Date.now();
const WARMUP = 40;
const SAMPLES = 400;

function percentile(sorted: number[], p: number): number {
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function report(name: string, perOp: number[]): void {
  const sorted = [...perOp].sort((a, b) => a - b);
  process.stderr.write(
    `[MARGIN_BENCH] metric=${name} p50_ns=${percentile(sorted, 0.5).toFixed(2)} p95_ns=${percentile(sorted, 0.95).toFixed(2)} samples=${sorted.length}\n`,
  );
}

// run(batch) performs batchOps operations; one clock pair per batch.
function timeBatches(batchOps: number, run: (batch: number) => void): number[] {
  for (let b = 0; b < WARMUP; b++) run(b);
  const out: number[] = [];
  for (let b = 0; b < SAMPLES; b++) {
    const t0 = performance.now();
    run(WARMUP + b);
    out.push(((performance.now() - t0) * 1_000_000) / batchOps);
  }
  return out;
}

function buildAccount(quoteTime: number, equity: number, margin: number): Record<string, unknown> {
  const norm = (accountMetricsMod as Record<string, unknown>).normalizeAccountMetrics as
    | ((payload: unknown, prev: unknown, opts: unknown) => Record<string, unknown>)
    | undefined;
  if (typeof norm === 'function') {
    return norm(
      {
        login: 5058375, balance: 1_000_000, credit: 0, equity, used_margin: margin,
        free_margin: equity - margin, margin_level: (equity / margin) * 100, floating_pnl: 0,
        currency: 'USD', currency_digits: 2, leverage: 100, status: 'valid',
        calculated_at: quoteTime, publication_token: '10000000000000000001',
      },
      null,
      { login: 5058375, now: quoteTime },
    );
  }
  return {
    login: 5058375, balance: 1_000_000, credit: 0, equity, margin, freeMargin: equity - margin,
    marginLevel: (equity / margin) * 100, unrealizedPL: 0, currency: 'USD', currencyConfirmed: true,
    currencyDigits: 2, leverage: 100, metricsStatus: 'valid', metricsSentAt: quoteTime, metricsClientAt: quoteTime,
  };
}

// Installs a rAF shim that stores the callback instead of running it.
function installRafShim(): { take: () => FrameRequestCallback | null; clear: () => void } {
  let pending: FrameRequestCallback | null = null;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    pending = cb;
    return 1;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => {
    pending = null;
  }) as typeof cancelAnimationFrame;
  return {
    take: () => {
      const cb = pending;
      pending = null;
      return cb;
    },
    clear: () => {
      pending = null;
    },
  };
}

function sectionRawTickPending(): void {
  const raf = installRafShim();
  liveQuotes.resetLiveQuotesForTests();
  // Schedules one flush that is never run, so every later tick takes the pending path.
  liveQuotes.setLiveQuote({ symbol: 'EURUSD', bid: 1.1, ask: 1.1002, timestamp: QUOTE_TIME });
  const OPS = 12000;
  const samples = timeBatches(OPS, (b) => {
    for (let i = 0; i < OPS; i++) {
      const idx = i & 3;
      const v = BASE_BIDS[idx] + ((((b * OPS + i) & 63) + 1) * 0.0001);
      liveQuotes.setLiveQuote({ symbol: SYMS[idx], bid: v, ask: v + 0.0002, timestamp: QUOTE_TIME });
    }
  });
  report('raw_tick_pending', samples);
  expect(raf.take()).not.toBeNull();
}

function sectionRawTickNewFrame(): void {
  const raf = installRafShim();
  liveQuotes.resetLiveQuotesForTests();
  raf.clear();
  const CYCLES = 64;
  const samples = timeBatches(CYCLES, (b) => {
    for (let i = 0; i < CYCLES; i++) {
      const idx = i & 3;
      const v = BASE_BIDS[idx] + ((((b * CYCLES + i) & 63) + 1) * 0.0001);
      liveQuotes.setLiveQuote({ symbol: SYMS[idx], bid: v, ask: v + 0.0002, timestamp: QUOTE_TIME });
      const cb = raf.take();
      if (cb) cb(0);
    }
  });
  report('raw_tick_new_frame_flush', samples);
}

function sectionFooter(): void {
  const raf = installRafShim();
  liveQuotes.resetLiveQuotesForTests();
  raf.clear();
  const footerPositions = Array.from({ length: 20 }, (_, i) => {
    const idx = i & 3;
    const open = BASE_BIDS[idx];
    return {
      ticket: 1000 + i, symbol: SYMS[idx], side: i % 3 === 0 ? 'SELL' : 'BUY', volume: 0.25,
      openPrice: open, price_open: open, currentPrice: open, price_current: open,
      contractSize: idx === 2 ? 100 : idx === 3 ? 100 : 100000,
      contract_size: idx === 2 ? 100 : idx === 3 ? 100 : 100000,
      lot_divisor: 1, calc_mode: idx === 3 ? 'cfd' : 'forex', profit_currency: 'USD',
      digits: idx === 2 ? 3 : idx === 3 ? 2 : 5, swap: 0, commission: 0, profit: 0, margin: 210,
    };
  });
  const footerAccount = buildAccount(QUOTE_TIME, 1_000_000, 4_200);
  let footerSink = 0;
  let footerUnsub = () => {};
  const createLive = (useLiveMetricsMod as Record<string, unknown>).createLiveAccountMetrics as
    | ((acc: unknown, pos: readonly unknown[]) => {
        subscribe: (fn: () => void) => () => void;
        values: { equity: () => number | null; freeMargin: () => number | null; marginLevel: () => number | null; floatingPnL: () => number | null };
      })
    | undefined;
  if (typeof createLive === 'function') {
    const source = createLive(footerAccount, footerPositions);
    footerUnsub = source.subscribe(() => {
      footerSink = (source.values.equity() ?? 0) + (source.values.freeMargin() ?? 0)
        + (source.values.marginLevel() ?? 0) + (source.values.floatingPnL() ?? 0);
    });
  } else {
    const agg = (liveAgg as Record<string, unknown>).getPositionAggregatesForArray as (p: readonly unknown[]) => unknown;
    const compiledAgg = agg(footerPositions);
    const resolved = tradeDock.resolveTradeAccountMetrics(footerAccount as never, QUOTE_TIME);
    footerUnsub = liveQuotes.subscribeLiveQuotes(() => {
      const res = (liveAgg as unknown as {
        computeLiveAccountMetricsFromAggregates: (m: unknown, a: unknown) => {
          equity: number | null; freeMargin: number | null; marginLevel: number | null; floatingPnL: number | null;
        };
      }).computeLiveAccountMetricsFromAggregates(resolved, compiledAgg);
      footerSink = (res.equity ?? 0) + (res.freeMargin ?? 0) + (res.marginLevel ?? 0) + (res.floatingPnL ?? 0);
    });
  }
  const CYCLES = 64;
  const samples = timeBatches(CYCLES, (b) => {
    for (let i = 0; i < CYCLES; i++) {
      const idx = i & 3;
      const v = BASE_BIDS[idx] + ((((b * CYCLES + i) & 63) + 1) * 0.005);
      liveQuotes.setLiveQuote({ symbol: SYMS[idx], bid: v, ask: v + 0.0002, timestamp: QUOTE_TIME });
      const cb = raf.take();
      if (cb) cb(performance.now());
    }
  });
  footerUnsub();
  report('footer_quote_flush', samples);
  expect(Number.isFinite(footerSink)).toBe(true);
}

function makeTickets() {
  const volumes = [0.1, 50, 20, 0.9, 99.9];
  return Array.from({ length: 1000 }, (_, i) => {
    const open = (1_000_000 + (i % 37)) / 10_000;
    return {
      ticket: 2000 + i, symbol: 'XAUUSD', side: i % 3 ? 'BUY' : 'SELL', volume: volumes[i % volumes.length],
      openPrice: open, price_open: open, currentPrice: open, price_current: open,
      contractSize: 1, contract_size: 1, lot_divisor: 1, calc_mode: 'cfd', profit_currency: 'USD',
      digits: 4, profit: 0, margin: 10,
    };
  });
}

function sectionIndexedReprice(): void {
  const raf = installRafShim();
  raf.clear();
  liveQuotes.resetLiveQuotesForTests();
  const tickets = makeTickets();
  const repriceAccount = buildAccount(QUOTE_TIME, 1_000_000, 10_000);
  const prepareBook = (liveAgg as Record<string, unknown>).prepareAccountProfitBook as
    | ((m: unknown, p: readonly unknown[], c: string, d: number) => unknown)
    | undefined;
  let runReprice: (bid: number, ask: number) => number;
  if (typeof prepareBook === 'function') {
    const display = (tradeDock as Record<string, unknown>).resolveAccountDisplay as (a: unknown) => unknown;
    const metricsDisplay = display(repriceAccount);
    const book = prepareBook(metricsDisplay, tickets, 'USD', 2) as { symbols: { buy: { period?: number } }[] };
    expect(book.symbols[0].buy.period).toBe(1000);
    const afterSeq = (liveQuotes as unknown as { getLiveQuoteSequence: () => number }).getLiveQuoteSequence();
    const compute = (liveAgg as unknown as {
      computeLiveAccountMetricsFromAggregates: (m: unknown, b: unknown, after: number, now: number, prev?: unknown) => { floatingPnL: number | null };
    }).computeLiveAccountMetricsFromAggregates;
    let prev: unknown = metricsDisplay;
    runReprice = (bid, ask) => {
      liveQuotes.setLiveQuote({ symbol: 'XAUUSD', bid, ask, timestamp: QUOTE_TIME });
      const next = compute(metricsDisplay, book, afterSeq, QUOTE_TIME, prev);
      prev = next;
      return next.floatingPnL ?? 0;
    };
  } else {
    const agg = ((liveAgg as Record<string, unknown>).getPositionAggregatesForArray as (p: readonly unknown[]) => unknown)(tickets);
    const resolved = tradeDock.resolveTradeAccountMetrics(repriceAccount as never, QUOTE_TIME);
    const compute = (liveAgg as unknown as {
      computeLiveAccountMetricsFromAggregates: (m: unknown, a: unknown) => { floatingPnL: number | null };
    }).computeLiveAccountMetricsFromAggregates;
    runReprice = (bid, ask) => {
      liveQuotes.setLiveQuote({ symbol: 'XAUUSD', bid, ask, timestamp: QUOTE_TIME });
      return compute(resolved, agg).floatingPnL ?? 0;
    };
  }
  let sink = 0;
  const OPS = 4096;
  const samples = timeBatches(OPS, (b) => {
    for (let i = 0; i < OPS; i++) {
      const p = 100.1 + ((((b * 17 + i) & 255) + 1) * 0.0003);
      sink = runReprice(p, p + 0.0001);
    }
  });
  report('indexed_reprice_1000', samples);
  expect(sink).not.toBe(0);
}

function sectionBulkClose(): void {
  const raf = installRafShim();
  raf.clear();
  liveQuotes.resetLiveQuotesForTests();
  const tickets = makeTickets();
  let sink = 0;
  const OPS = 4096;
  const samples = timeBatches(OPS, (b) => {
    for (let i = 0; i < OPS; i++) {
      const p = 100.1 + ((((b * 17 + i) & 255) + 1) * 0.0003);
      liveQuotes.setLiveQuote({ symbol: 'XAUUSD', bid: p, ask: p + 0.0001, timestamp: QUOTE_TIME });
      sink = liveAgg.getLiveBulkCloseCounts(tickets).profitable;
    }
  });
  report('bulk_close_indexed_1000', samples);
  expect(sink).toBeGreaterThanOrEqual(0);
}

const SECTIONS: Record<string, () => void> = {
  raw_tick_pending: sectionRawTickPending,
  raw_tick_new_frame_flush: sectionRawTickNewFrame,
  footer_quote_flush: sectionFooter,
  indexed_reprice_1000: sectionIndexedReprice,
  bulk_close_indexed_1000: sectionBulkClose,
};

describe('Margin latency harness (sections in the order given by MARGIN_SECTION)', () => {
  it('runs each named section after its own reset and warm-up', () => {
    const names = (process.env.MARGIN_SECTION ?? '').split(',').filter(Boolean);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const fn = SECTIONS[name];
      expect(fn, `unknown section '${name}'`).toBeTypeOf('function');
      fn();
    }
  }, 600000);
});
