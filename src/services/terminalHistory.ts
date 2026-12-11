import * as brokerSession from './brokerSession';
import {
    clearTradeHistoryRequestCache,
    invalidateSettledTradeHistoryReads,
    tradeGatewayApi,
    type TradeHistoryDataSet,
} from '../api/tradeGateway';

type HistoryListener = (data: TradeHistoryDataSet, ordersPending: boolean, dealsPending?: boolean) => void;

type HistoryCacheEntry = {
    login: number;
    scopeKey: string;
    data: TradeHistoryDataSet;
    ordersPending: boolean;
    dealsPending: boolean;
};

type HistoryFlight = {
    generation: number;
    serial: number;
    promise: Promise<TradeHistoryDataSet>;
    listeners: Set<HistoryListener>;
};

let generation = 0;
let publishSerial = 0;
let primed = false;
let cache: HistoryCacheEntry | null = null;
const flights = new Map<string, HistoryFlight>();

const historyRequestKey = (login: number, scopeKey: string): string => `${scopeKey}\u0000${login}`;

const matchesCache = (login: number, scopeKey: string): HistoryCacheEntry | null => (
    cache && cache.login === login && cache.scopeKey === scopeKey ? cache : null
);

export const peekTerminalHistory = (login: number, scopeKey: string): HistoryCacheEntry | null => (
    matchesCache(login, scopeKey)
);

const hasHistoryDataErrors = (data: TradeHistoryDataSet): boolean => Boolean(
    data.errors.positions || data.errors.deals || data.errors.orders,
);

const publishHistory = (
    flight: HistoryFlight,
    login: number,
    scopeKey: string,
    data: TradeHistoryDataSet,
    ordersPending: boolean,
    dealsPending = false,
) => {
    if (flight.generation !== generation || flight.serial !== publishSerial) return;
    if (hasHistoryDataErrors(data)) {
        if (cache && cache.login === login && cache.scopeKey === scopeKey) {
            cache = null;
        }
    } else {
        cache = { login, scopeKey, data, ordersPending, dealsPending };
    }
    flight.listeners.forEach(listener => listener(data, ordersPending, dealsPending));
};

// Drops the account-history snapshot when the signed-in account changes.
// The next read must not reuse another account's deals or orders.
export const resetTerminalHistorySession = (): void => {
    generation += 1;
    publishSerial += 1;
    primed = false;
    cache = null;
    flights.clear();
    clearTradeHistoryRequestCache();
};

if (typeof brokerSession.onSessionChange === 'function') {
    brokerSession.onSessionChange((reason) => {
        if (reason === 'token_rotation') return;
        resetTerminalHistorySession();
    });
}

// The first refresh shares the prefetch already in flight. Later refreshes,
// such as a fill or close, drop that snapshot so the next read is current.
export const beginTradeHistoryRefresh = (): void => {
    if (primed) {
        generation += 1;
        publishSerial += 1;
        cache = null;
        flights.clear();
        clearTradeHistoryRequestCache();
    }
    primed = true;
};

// Cheap invalidation for fills that cannot change closed history (opens, pending orders):
// the next History tab mount refetches instead of reusing a snapshot without the new deals.
// No network read happens here.
export const invalidateTerminalHistory = (): void => {
    // Drop only settled snapshots. In-flight reads (a gated close read, the tab's own load) keep
    // running and are delivered to their callers: nothing here may fail them.
    cache = null;
    // A flight that started before this call still resolves for its caller, but must not
    // publish its older snapshot as the cache; new loads start a fresh flight.
    publishSerial += 1;
    flights.clear();
    invalidateSettledTradeHistoryReads();
};

let mountedHistoryTabs = 0;

// The History tab registers while mounted so background refreshes know a visible tab needs
// one refresh after an invalidation.
export const registerHistoryTabMounted = (): (() => void) => {
    mountedHistoryTabs += 1;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        mountedHistoryTabs -= 1;
    };
};

export const isHistoryTabMounted = (): boolean => mountedHistoryTabs > 0;

export const loadTerminalHistory = (
    login: number,
    scopeKey: string,
    options?: { force?: boolean; refresh?: boolean; onUpdate?: HistoryListener },
): Promise<TradeHistoryDataSet> => {
    const key = historyRequestKey(login, scopeKey);
    const force = options?.force === true;
    const refresh = options?.refresh === true;
    const onUpdate = options?.onUpdate;

    if (!force) {
        const existing = flights.get(key);
        if (existing && existing.generation === generation) {
            if (onUpdate) {
                existing.listeners.add(onUpdate);
                const cached = matchesCache(login, scopeKey);
                if (cached) onUpdate(cached.data, cached.ordersPending, cached.dealsPending);
            }
            return existing.promise.finally(() => {
                if (onUpdate) existing.listeners.delete(onUpdate);
            });
        }
        const cached = matchesCache(login, scopeKey);
        if (!refresh && cached && !cached.ordersPending && !cached.dealsPending) {
            onUpdate?.(cached.data, false, false);
            return Promise.resolve(cached.data);
        }
    }

    const flight: HistoryFlight = {
        generation,
        serial: ++publishSerial,
        promise: Promise.resolve({
            positions: [],
            deals: [],
            orders: [],
            errors: { positions: null, deals: null, orders: null },
        }),
        listeners: new Set(onUpdate ? [onUpdate] : []),
    };
    const promise = tradeGatewayApi.getHistoryDataSet(login, {
        force,
        onPartial: (data, meta) => publishHistory(
            flight,
            login,
            scopeKey,
            data,
            meta?.ordersPending ?? true,
            meta?.dealsPending ?? false,
        ),
    }).then((data) => {
        publishHistory(flight, login, scopeKey, data, false, false);
        return data;
    }).finally(() => {
        if (flights.get(key)?.promise === promise) flights.delete(key);
    });
    flight.promise = promise;
    flights.set(key, flight);
    return promise;
};
