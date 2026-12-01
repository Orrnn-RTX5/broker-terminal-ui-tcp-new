import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyBrokerChrome, BROKER_CHROME_EVENT, getBrokerChrome, keepsVerifiedBrokerName } from './brokerChrome';

afterEach(() => {
  applyBrokerChrome({});
  vi.restoreAllMocks();
});

describe('broker chrome sync guard', () => {
  it('keeps the verified name for the same broker when a sync has no resolved name', () => {
    applyBrokerChrome({ brokerId: 'fixture-routing', brokerName: 'Fixture Markets', verifiedName: true, serverUrl: 'https://fixture.example' });
    expect(getBrokerChrome().brokerName).toBe('Fixture Markets');
    expect(keepsVerifiedBrokerName('fixture-routing', '')).toBe(true);
    expect(keepsVerifiedBrokerName('other-routing', '')).toBe(false);
    expect(keepsVerifiedBrokerName('fixture-routing', 'Fixture Markets')).toBe(false);
  });

  it('keeps nothing when no name was verified', () => {
    applyBrokerChrome({ brokerId: 'fixture-routing', brokerName: 'Fixture Markets' });
    expect(keepsVerifiedBrokerName('fixture-routing', '')).toBe(false);
  });

  it('dispatches one chrome event for identical chrome applied repeatedly', () => {
    applyBrokerChrome({});
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    applyBrokerChrome({ brokerId: 'fixture-routing', brokerName: 'Fixture Markets' });
    applyBrokerChrome({ brokerId: 'fixture-routing', brokerName: 'Fixture Markets' });
    applyBrokerChrome({ brokerId: 'fixture-routing', brokerName: 'Fixture Markets' });
    const chromeEvents = dispatch.mock.calls.filter(([event]) => (event as Event).type === BROKER_CHROME_EVENT);
    expect(chromeEvents).toHaveLength(1);
    expect(getBrokerChrome().brokerName).toBe('Fixture Markets');
  });
});
