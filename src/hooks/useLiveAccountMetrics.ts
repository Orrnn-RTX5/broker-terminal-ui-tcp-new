import { useSyncExternalStore } from 'react';
import { isAccountMetricStale, resolveAccountDisplay, sameAccountDisplay, type TradeAccountMetricInput } from '../components/BottomDock.trade';
import {
  getLiveQuoteFrameTime, getLiveQuoteSequence, getLiveQuotesVersion, subscribeLiveQuotes,
} from '../services/liveQuotes';
import { computeLiveAccountMetricsFromAggregates, prepareAccountProfitBook } from '../services/livePositionAggregates';
import { selectAccountForDisplay, useAppStore, type Account } from '../store/useAppStore';
import { readBackendCurrencyDigits } from '../utils/accountCurrency';

type LiveField = 'equity' | 'freeMargin' | 'marginLevel' | 'floatingPnL';
const noop = () => {};
const callListener = (listener: () => void) => listener();
const now = () => performance.timeOrigin + performance.now();

const activeSources = new Set<ReturnType<typeof makeSource>>();
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let expiryAt = Infinity;

function scheduleExpiry(time: number) {
  let earliest = Infinity;
  for (const source of activeSources) earliest = Math.min(earliest, source.deadline());
  // An already armed timer can wake early and pick up a later deadline.
  // Moving quotes usually extend the deadline, so they need no new timer.
  if (earliest === expiryAt || (earliest > expiryAt && Number.isFinite(earliest))) return;
  if (expiryTimer !== undefined) clearTimeout(expiryTimer);
  expiryAt = earliest;
  expiryTimer = Number.isFinite(earliest) ? setTimeout(expireSources, Math.max(1, Math.ceil(earliest - time))) : undefined;
}

function expireSources() {
  expiryAt = Infinity;
  expiryTimer = undefined;
  const time = now();
  for (const source of activeSources) source.expire(time);
  scheduleExpiry(time);
}

function makeSource(initialAccount: TradeAccountMetricInput | null | undefined, positions: readonly unknown[], storeBacked: boolean) {
  let account = initialAccount;
  const display = resolveAccountDisplay(account);
  let latest = display;
  let published = display;
  let book = prepareBook();
  const canProject = book !== null || (storeBacked && positions.length > 0
    && !display.envelopeStale && account?.currencyConfirmed !== true);
  let afterSequence = account?.metricsQuoteSequence ?? getLiveQuoteSequence();
  let version = getLiveQuotesVersion();
  let observedVersion = -1;
  const listeners = new Set<() => void>();
  let stop = noop;

  function prepareBook() {
    const digits = readBackendCurrencyDigits(account);
    return account?.currencyConfirmed === true && digits !== undefined
      ? prepareAccountProfitBook(display, positions, account.currency, digits) : null;
  }

  const notify = () => {
    if (published === latest) return;
    published = latest;
    listeners.forEach(callListener);
  };
  const getSnapshot = () => {
    const nextVersion = getLiveQuotesVersion();
    if (nextVersion === observedVersion) return latest;
    observedVersion = nextVersion;
    if (book && nextVersion !== version) {
      version = nextVersion;
      // During a flush this is the flush time; otherwise a fresh clock reading.
      const time = getLiveQuoteFrameTime();
      latest = computeLiveAccountMetricsFromAggregates(display, book, afterSequence, time, latest);
      // Only an earlier deadline needs a new timer; later ones wake the armed timer early.
      if (listeners.size && book.expiresAt < expiryAt) scheduleExpiry(time);
    }
    return latest;
  };

  const rebase = (next: Account | null, previous: Account | null) => {
    if (next === previous || !next || !sameAccountDisplay(account as Account, next)) return;
    const oldBook = book;
    const priorCurrency = account?.currencyConfirmed;
    account = next;
    afterSequence = next.metricsQuoteSequence ?? getLiveQuoteSequence();
    version = getLiveQuotesVersion();
    book = priorCurrency === next.currencyConfirmed ? oldBook : prepareBook();
    if (book) book.expiresAt = Infinity;
    const changed = latest !== display;
    latest = display;
    if (changed) notify();
  };

  const source = {
    display,
    getSnapshot,
    canProject,
    deadline: () => book?.expiresAt ?? Infinity,
    expire: (time: number) => {
      if (book && book.expiresAt <= time) {
        book.expiresAt = Infinity;
        latest = book.expired;
        notify();
      }
    },
    values: {
      equity: () => getSnapshot().equity,
      freeMargin: () => getSnapshot().freeMargin,
      marginLevel: () => getSnapshot().marginLevel,
      floatingPnL: () => getSnapshot().floatingPnL,
    },
    stale: {
      equity: () => isAccountMetricStale(getSnapshot(), 'equity'),
      freeMargin: () => isAccountMetricStale(getSnapshot(), 'freeMargin'),
      marginLevel: () => isAccountMetricStale(getSnapshot(), 'marginLevel'),
      floatingPnL: () => isAccountMetricStale(getSnapshot(), 'unrealizedPL'),
    },
    subscribe: (listener: () => void) => {
      if (!canProject) return noop;
      listeners.add(listener);
      if (listeners.size === 1) {
        activeSources.add(source);
        const unsubscribeQuotes = subscribeLiveQuotes(() => {
          getSnapshot();
          notify();
        });
        const unsubscribeStore = storeBacked ? useAppStore.subscribe((state, previous) => {
          const nextAccount = selectAccountForDisplay(state);
          const previousAccount = selectAccountForDisplay(previous);
          if (nextAccount === previousAccount) return;
          rebase(nextAccount, previousAccount);
          if (expiryAt !== Infinity) scheduleExpiry(now());
        }) : undefined;
        stop = () => {
          unsubscribeQuotes();
          unsubscribeStore?.();
        };
        if (storeBacked) rebase(selectAccountForDisplay(useAppStore.getState()), account as Account | null);
        source.expire(now());
        if (book && Number.isFinite(book.expiresAt)) scheduleExpiry(now());
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          stop();
          activeSources.delete(source);
          if (expiryAt !== Infinity) scheduleExpiry(now());
        }
      };
    },
  };
  return source;
}

const emptySource = makeSource(null, [], false);
const accountSources = new WeakMap<TradeAccountMetricInput, WeakMap<readonly unknown[], ReturnType<typeof makeSource>>>();
const dockAccountSources = new WeakMap<TradeAccountMetricInput, WeakMap<readonly unknown[], ReturnType<typeof makeSource>>>();

export function createLiveAccountMetrics(
  account: TradeAccountMetricInput | null | undefined,
  positions: readonly unknown[],
  storeBacked = false,
) {
  if (!account) return emptySource;
  const sources = storeBacked ? dockAccountSources : accountSources;
  let byPositions = sources.get(account);
  if (!byPositions) {
    byPositions = new WeakMap();
    sources.set(account, byPositions);
  }
  let source = byPositions.get(positions);
  if (!source) {
    source = makeSource(account, positions, storeBacked);
    byPositions.set(positions, source);
  }
  return source;
}

export function useLiveAccountMetric(source: ReturnType<typeof createLiveAccountMetrics>, field: LiveField) {
  const getValue = source.values[field];
  return useSyncExternalStore(source.subscribe, getValue, getValue);
}

export function useLiveAccountMetricStale(source: ReturnType<typeof createLiveAccountMetrics>, field: LiveField) {
  const getStale = source.stale[field];
  return useSyncExternalStore(source.subscribe, getStale, getStale);
}
