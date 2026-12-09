import { useSyncExternalStore } from 'react';
import * as brokerSession from '../services/brokerSession';

const noopSubscribe = () => () => undefined;

const getMarketScopeKey = (): string => (
  typeof brokerSession.getCommittedBrokerMarketScopeKey === 'function'
    ? brokerSession.getCommittedBrokerMarketScopeKey()
    : ''
);

const subscribeMarketScope = (callback: () => void): (() => void) => (
  typeof brokerSession.onCommittedBrokerMarketScopeChange === 'function'
    ? brokerSession.onCommittedBrokerMarketScopeChange(callback)
    : noopSubscribe()
);

/**
 * Stable broker-market identity shared across guest, login, logout, and
 * account switches on the same broker. Changes only when switching to another
 * broker/server so chart candles and live quotes stay uninterrupted.
 */
export const useBrokerMarketScope = (): string => {
  return useSyncExternalStore(
    subscribeMarketScope,
    getMarketScopeKey,
    getMarketScopeKey,
  );
};
