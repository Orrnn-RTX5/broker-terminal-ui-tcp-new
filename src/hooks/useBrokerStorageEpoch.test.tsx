// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyBrokerChrome, BROKER_CHROME_EVENT } from '../services/brokerChrome';
import { BROKER_ROUTING_HANDLES_STORAGE_KEY } from '../services/brokerRoutingHandles';
import { useBrokerStorageEpoch, isBrokerIdentityStorageKey } from './useBrokerStorageEpoch';

const watch = () => {
  let renders = 0;
  const view = renderHook(() => {
    renders += 1;
    return useBrokerStorageEpoch();
  });
  return { view, renders: () => renders };
};

const storageEvent = (key: string | null) => {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key }));
  });
};

// Each test starts from the same explicit reset: no storage, no broker chrome. Assertions are relative to the epoch
// value read before each action, so the count is never an absolute number of earlier listener bumps.
beforeEach(() => {
  localStorage.clear();
  applyBrokerChrome({});
});

afterEach(() => {
  cleanup();
  applyBrokerChrome({});
  localStorage.clear();
});

describe('useBrokerStorageEpoch storage filter', () => {
  it('ignores a storage event for an unrelated key: no epoch move and no re-render', () => {
    const { view, renders } = watch();
    const epoch = view.result.current;
    const before = renders();
    storageEvent('unrelated_feature_flag');
    storageEvent('rtx_saved_username');
    expect(view.result.current).toBe(epoch);
    expect(renders()).toBe(before);
  });

  it('moves the epoch and re-renders for a broker identity key', () => {
    const { view, renders } = watch();
    const epoch = view.result.current;
    const before = renders();
    storageEvent('broker_name');
    // Relative to the value before the event: other listeners can move the epoch too.
    expect(view.result.current).toBeGreaterThan(epoch);
    expect(renders()).toBeGreaterThan(before);
  });

  it('moves the epoch for the routing-handle key the module stores', () => {
    const { view } = watch();
    const epoch = view.result.current;
    storageEvent(BROKER_ROUTING_HANDLES_STORAGE_KEY);
    expect(view.result.current).toBeGreaterThan(epoch);
  });

  it('moves the epoch when storage is cleared (null key)', () => {
    const { view } = watch();
    const epoch = view.result.current;
    storageEvent(null);
    // Other storage listeners also react to a clear and bump the epoch themselves, so the count can be above one.
    expect(view.result.current).toBeGreaterThan(epoch);
  });

  it('classifies the keys the identity hooks read', () => {
    for (const key of ['broker_id', 'rtx_broker_id', 'broker_name', 'rtx_broker_server', 'server_url', 'logo_url', 'backend_url', 'rtx_account_sessions_v3', 'account_type', BROKER_ROUTING_HANDLES_STORAGE_KEY]) {
      expect(isBrokerIdentityStorageKey(key)).toBe(true);
    }
    for (const key of ['unrelated_feature_flag', 'rtx_saved_username', 'rtx_last_login', 'theme']) {
      expect(isBrokerIdentityStorageKey(key)).toBe(false);
    }
  });
});

describe('useBrokerStorageEpoch chrome events', () => {
  it('moves the epoch once for a chrome change and not for the same chrome applied again', () => {
    const { view } = watch();
    applyBrokerChrome({});
    const epoch = view.result.current;
    let events = 0;
    const onEvent = () => { events += 1; };
    window.addEventListener(BROKER_CHROME_EVENT, onEvent);
    try {
      act(() => { applyBrokerChrome({ brokerId: 'fixture-routing', brokerName: 'Fixture Markets' }); });
      const afterFirst = view.result.current;
      expect(afterFirst).toBeGreaterThan(epoch);
      act(() => {
        applyBrokerChrome({ brokerId: 'fixture-routing', brokerName: 'Fixture Markets' });
        applyBrokerChrome({ brokerId: 'fixture-routing', brokerName: 'Fixture Markets' });
      });
      expect(view.result.current).toBe(afterFirst);
      expect(events).toBe(1);
    } finally {
      window.removeEventListener(BROKER_CHROME_EVENT, onEvent);
    }
  });
});
