// Latest (spread-widened) quote per held symbol.
//
// A market tick only writes here: O(1), no store write, no per-position work. Rows, the footer,
// the chart overlay and the other live consumers read the price at render time through
// livePositionMetrics.ts. Subscribers are notified at most once per animation frame, with a
// 100 ms timer fallback for hidden/throttled tabs where requestAnimationFrame is paused.
//
// Freshness rule (mirrors the previous patchPositionsFromTick behaviour): the most recently
// ARRIVED data wins, with no timestamp comparison, so a backend clock that differs from the tick
// clock can never switch live P/L off. A backend position write that carries new price/profit
// data calls invalidateLiveQuote(symbol), so that snapshot wins over the older quote until the
// next tick for the symbol arrives.
//
// Clock: a flush reads the clock once and subscribers see that time through getLiveQuoteFrameTime()
// while the flush is dispatched; any other reader gets a fresh reading, so a time from an earlier
// flush is never reused.
import {
  onCommittedBrokerAccountSessionScopeChange,
  onSessionChange,
} from './brokerSession';

export type LiveQuote = {
  symbol: string;
  bid: number;
  ask: number;
  timestamp: unknown;
  seq: number;
};

const quotes = new Map<string, LiveQuote>();
const rawSymbolCache = new Map<string, string>();
const subs = new Set<() => void>();
export const LIVE_QUOTES_WATCHDOG_MS = 100;
let version = 0;
let quoteSeq = 0;
// Time of the notification being dispatched; undefined outside a flush.
let dispatchTime: number | undefined;
let scheduled = false;
let scheduledFrame = 0;
let lastDispatchTime = -Infinity;
let rafId: number | null = null;
let watchdogTimer: ReturnType<typeof setTimeout> | null = null;

const normalizeSymbol = (raw: unknown): string => {
  if (typeof raw === 'string') {
    const cached = rawSymbolCache.get(raw);
    if (cached !== undefined) return cached;
    const norm = raw.trim().toUpperCase();
    if (rawSymbolCache.size < 4096) rawSymbolCache.set(raw, norm);
    return norm;
  }
  return String(raw ?? '').trim().toUpperCase();
};

const cancelRaf = (): void => {
  if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
  rafId = null;
};

const cancelPending = (): void => {
  cancelRaf();
  lastDispatchTime = -Infinity;
  if (watchdogTimer !== null) {
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
};

// Shared by every flush so notifying subscribers allocates no closure.
const callSubscriber = (fn: () => void): void => {
  try {
    fn();
  } catch {
    // Isolate subscriber errors so the remaining live panels stay updated.
  }
};

const emitNotify = (time?: number): void => {
  version += 1;
  const outer = dispatchTime;
  dispatchTime = time;
  subs.forEach(callSubscriber);
  dispatchTime = outer;
};

// Same clock as the quote timestamps producers stamp (performance.timeOrigin + performance.now()).
// timeOrigin is read at each call rather than cached at load, so a page-clock change is seen.
const wallTime = (): number => performance.timeOrigin + performance.now();

const fire = (time: number): void => {
  if (!scheduled) return;
  scheduled = false;
  cancelRaf();
  lastDispatchTime = time;
  emitNotify(time);
};

function onAnimationFrame(): void {
  if (!scheduled) return;
  // This frame callback has run, so there is nothing left to cancel.
  rafId = null;
  fire(wallTime());
}

function onWatchdog(): void {
  watchdogTimer = null;
  if (!scheduled) return;
  const time = wallTime();
  const remaining = lastDispatchTime + LIVE_QUOTES_WATCHDOG_MS - time;
  if (remaining > 0) {
    // A newer frame was queued after the last dispatch. Its fallback can run
    // slightly before its own 100 ms mark, but never later because of reuse.
    watchdogTimer = setTimeout(onWatchdog, Math.ceil(remaining));
  } else {
    fire(time);
  }
}

const scheduleFlush = (): void => {
  if (scheduled) return;
  scheduled = true;
  const frame = ++scheduledFrame;
  // Keep one watchdog across animation frames to avoid rearming on each quote flush.
  if (watchdogTimer === null) watchdogTimer = setTimeout(onWatchdog, LIVE_QUOTES_WATCHDOG_MS);
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(onAnimationFrame);
    if (scheduled && frame === scheduledFrame) rafId = id;
  }
};

/** O(1): store the latest quote and schedule one coalesced subscriber notification. */
export const setLiveQuote = (q: {
  symbol: string;
  bid: number;
  ask: number;
  timestamp?: unknown;
}): void => {
  const sym = normalizeSymbol(q.symbol);
  if (!sym) return;
  if (!sessionHooksBound) bindSessionHooks();
  quotes.set(sym, {
    symbol: sym,
    bid: q.bid,
    ask: q.ask,
    timestamp: q.timestamp ?? 0,
    seq: ++quoteSeq,
  });
  if (!scheduled) scheduleFlush();
};

/** Read a symbol already normalized by a position aggregate. */
export const getLiveQuoteForNormalizedSymbol = (symbol: string): LiveQuote | undefined => quotes.get(symbol);

export const getLiveQuote = (symbol: string): LiveQuote | undefined => {
  if (!symbol) return undefined;
  const sym = normalizeSymbol(symbol);
  return sym ? quotes.get(sym) : undefined;
};

/** Drop one symbol's quote (a newer backend snapshot wins until the next tick). No notify. */
export const invalidateLiveQuote = (symbol: string): void => {
  const sym = normalizeSymbol(symbol);
  if (sym) quotes.delete(sym);
};

export const getLiveQuoteSequence = (): number => quoteSeq;

export const getLiveQuotesVersion = (): number => version;

/**
 * Time of the flush being dispatched, else a fresh clock reading. A subscriber reading during a
 * flush gets the flush time without a clock read; any other reader gets the current time.
 */
export const getLiveQuoteFrameTime = (): number => dispatchTime ?? wallTime();

export const getLiveQuotesCount = (): number => quotes.size;

export const subscribeLiveQuotes = (fn: () => void): (() => void) => {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
};

export const clearLiveQuotes = (): void => {
  cancelPending();
  scheduled = false;
  if (quotes.size > 0) {
    quotes.clear();
    emitNotify();
  }
};

/** Drop quotes of symbols that no open position holds any more. */
export const pruneLiveQuotes = (heldSymbols: ReadonlySet<string>): void => {
  let removed = false;
  for (const key of quotes.keys()) {
    if (!heldSymbols.has(key)) {
      quotes.delete(key);
      removed = true;
    }
  }
  if (removed) emitNotify();
};

export const resetLiveQuotesForTests = (): void => {
  cancelPending();
  scheduled = false;
  quotes.clear();
  emitNotify();
};

// Session hooks are bound on the first stored quote, not at module load: there is nothing to
// clear before the first quote, and importing this module must stay side-effect free (tests and
// modules that mock brokerSession only partially load it transitively).
let sessionHooksBound = false;
function bindSessionHooks(): void {
  if (sessionHooksBound) return;
  sessionHooksBound = true;
  onSessionChange((reason) => {
    if (reason !== 'token_rotation') clearLiveQuotes();
  });
  onCommittedBrokerAccountSessionScopeChange(() => {
    clearLiveQuotes();
  });
}
