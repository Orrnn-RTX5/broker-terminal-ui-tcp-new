import { afterEach, describe, expect, it } from 'vitest';
import { PLATFORM_TITLE } from '../services/brokerDisplayName';
import { clearKnownBrokerServerName, recordBrokerServerIdentity } from '../services/brokerServerIdentity';
import { resolveLoginHeading, resolveLoginTitleBrandFallback, resolveLoginTitleBrandName } from './loginTitleBrand';

type RuntimeWindow = Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };
const webConfig = (extra: Record<string, unknown> = {}) => {
  (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = {
    BACKEND_TARGET: 'web', BROKER_ID: 'fixture-broker', API_HOST: 'https://api.fixture.example',
    WS_HOST: 'wss://api.fixture.example', DEFAULT_MT5_SERVER: 'Fixture-Live', ...extra,
  };
};

afterEach(() => {
  clearKnownBrokerServerName();
  delete (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__;
});

describe('login title brand text (MAJOR-3)', () => {
  it('shows the platform title before a broker is selected, even when BROKER_NAME is configured', () => {
    webConfig({ BROKER_NAME: 'Fixture Markets' });
    expect(resolveLoginTitleBrandName(undefined, false)).toBe(PLATFORM_TITLE);
    expect(resolveLoginTitleBrandName('Fixture Markets', false)).toBe(PLATFORM_TITLE);
    expect(PLATFORM_TITLE).toBe('RTX5 Terminal 64-Bit');
  });

  it('shows the selected broker display name after selection', () => {
    webConfig({ BROKER_NAME: 'Configured Name' });
    expect(resolveLoginTitleBrandName('  Fixture Markets ', true)).toBe('Fixture Markets');
  });

  it.each(['fixture-broker', 'fixture-feed'])('suppresses a published routing ID after server-label substitution (%s)', (serverName) => {
    webConfig();
    recordBrokerServerIdentity({ broker_id: 'fixture-broker', server_name: serverName });
    expect(resolveLoginHeading('Fixture-Live', true, 'fixture-broker', 'fixture-feed')).toBe('Sign in to Broker');
    expect(resolveLoginTitleBrandFallback('Fixture-Live', true, 'fixture-broker', 'fixture-feed')).toBe('B');
  });

  it('accepts a published server label that differs from the routing IDs', () => {
    webConfig();
    recordBrokerServerIdentity({ broker_id: 'fixture-broker', server_name: 'Fixture Markets' });
    expect(resolveLoginHeading('Fixture-Live', true, 'fixture-broker', 'fixture-feed')).toBe('Sign in to Fixture Markets');
  });

  it.each([undefined, '', 'Broker', 'https://api.fixture.example', 'fixture.example', 'RTX5 Terminal', 'RTX Terminal'])(
    'shows the generic placeholder for a selected broker with an unusable name %j',
    (value) => {
      expect(resolveLoginTitleBrandName(value, true)).toBe('Broker');
    },
  );
});
