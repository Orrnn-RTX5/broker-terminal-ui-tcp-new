import { afterEach, describe, expect, it } from 'vitest';
import { formatTerminalTitle, getWebTerminalTitle } from '../hooks/useTerminalTitle';
import { extractBrokerDiscoveryList } from './brokerDiscovery';
import { brokerDisplayName, BROKER_PLACEHOLDER_NAME, cleanBrokerName, legacyBrokerDisplayName, PLATFORM_TITLE, resolveTerminalTitle } from './brokerDisplayName';
import { clearKnownBrokerServerName } from './brokerServerIdentity';

// MAJOR-2: a routing id (broker id) is never a display name. Only configured display names reach the title.

type RuntimeWindow = Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };

const routingIdOnlyConfig = () => {
  (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = {
    BACKEND_TARGET: 'web',
    BROKER_ID: 'acme-routing',
    API_HOST: 'https://acme.example.com',
    WS_HOST: 'wss://acme.example.com',
    DEFAULT_MT5_SERVER: 'acme-routing',
  };
};

afterEach(() => {
  clearKnownBrokerServerName();
  localStorage.clear();
  delete (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__;
});

describe('routing ids are never display names (MAJOR-2)', () => {
  it('resolveTerminalTitle({ brokerId }) returns the platform title', () => {
    expect(resolveTerminalTitle({ brokerId: 'acme' })).toBe(PLATFORM_TITLE);
    expect(resolveTerminalTitle({ broker_id: 'acme', id: 'acme' })).toBe(PLATFORM_TITLE);
  });

  it('the post-login title never shows a routing id when no display name is configured', () => {
    routingIdOnlyConfig();
    expect(getWebTerminalTitle()).toBe(PLATFORM_TITLE);
    expect(getWebTerminalTitle()).not.toMatch(/acme/i);
  });

  it('keeps an unnamed directory row in routing and resolves its label only for display', () => {
    const [broker] = extractBrokerDiscoveryList([{ broker_id: 'acme-routing', server_url: 'https://broker.example' }]);
    expect(broker).toMatchObject({ broker_id: 'acme-routing', broker_name: 'acme-routing' });
    expect(broker?.name).toBeFalsy();
    expect(cleanBrokerName(broker.broker_name, broker.broker_id) || BROKER_PLACEHOLDER_NAME).toBe('Broker');
  });

  it('the status title never shows a routing id (the StatusBar title is built from the same helpers)', () => {
    routingIdOnlyConfig();
    const title = formatTerminalTitle(
      { accountId: '100043', brokerName: 'acme-routing', marginMode: 'Hedge' },
      'EURUSD',
      'm15',
    );
    expect(title).toMatch(/^RTX5 Terminal 64-Bit - 100043/);
    expect(title).not.toMatch(/acme/i);
  });

  it('ignores names from restored storage even with matching broker identity', () => {
    routingIdOnlyConfig();
    localStorage.setItem('broker_id', 'acme-routing');
    localStorage.setItem('broker_name', 'ACME-routing');
    localStorage.setItem('rtx_broker_presentation_v1', JSON.stringify({ brokerId: 'acme-routing', brokerName: 'acme-routing' }));
    expect(brokerDisplayName('acme-routing')).toBe('Broker');
    expect(resolveTerminalTitle({ brokerId: 'acme-routing', brokerName: 'ACME-routing' })).toBe(PLATFORM_TITLE);
  });

  it('uses only the screened presentation caption after restarting for another broker', () => {
    routingIdOnlyConfig();
    const cache = { brokerId: 'previous-desk', brokerName: 'Desk Lookup', serverUrl: 'https://previous.example' };
    localStorage.setItem('broker_id', cache.brokerId);
    localStorage.setItem('broker_name', cache.brokerName);
    localStorage.setItem('rtx_broker_presentation_v1', JSON.stringify(cache));
    expect(brokerDisplayName(cache.brokerId)).toBe('Broker');
    expect(legacyBrokerDisplayName(cache.brokerId)).toBe(cache.brokerName);

    localStorage.setItem('rtx_broker_presentation_v1', JSON.stringify({ ...cache, displayName: 'Desk Markets' }));
    expect(brokerDisplayName(cache.brokerId)).toBe('Broker');
    (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__!.BACKEND_TARGET = 'desktop';
    localStorage.setItem('server_url', cache.serverUrl);
    expect(brokerDisplayName(cache.brokerId)).toBe('Desk Markets');
  });
});
