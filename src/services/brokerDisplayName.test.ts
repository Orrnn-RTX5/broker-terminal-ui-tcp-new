import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { brokerDisplayName, getBrokerCaptionOwnerRoutingIds, getBrokerCaptionRoutingIds, legacyBrokerDisplayName } from './brokerDisplayName';
beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllEnvs());
describe('broker display labels', () => {
  it('does not infer broker names from known domains or ids', () => {
    expect(brokerDisplayName('https://service.achieverfinancials.com')).toBe('Broker');
    expect(brokerDisplayName('https://services.growtradingacademy.com')).toBe('Broker');
    expect(brokerDisplayName('gta_broker')).toBe('gta_broker');
  });
  it('uses the configured full name for an older matching saved session only', () => {
    vi.stubEnv('VITE_BACKEND_URL', 'https://broker.example');
    vi.stubEnv('VITE_WS_HOST', 'wss://broker.example');
    vi.stubEnv('VITE_BROKER_ID', 'primary-routing');
    vi.stubEnv('VITE_DEFAULT_MT5_SERVER', 'pinned-routing');
    vi.stubEnv('VITE_BROKER_NAME', 'Example Markets');
    expect(brokerDisplayName('https://broker.example', 'Broker')).toBe('Example Markets');
    expect(brokerDisplayName('https://other.example')).toBe('Broker');
  });
  it('keeps a pinned alias available for saved-account lookup and masks it in display', () => {
    vi.stubEnv('VITE_BACKEND_URL', 'https://broker.example');
    vi.stubEnv('VITE_WS_HOST', 'wss://broker.example');
    vi.stubEnv('VITE_BROKER_ID', 'primary-routing');
    vi.stubEnv('VITE_DEFAULT_MT5_SERVER', 'pinned-routing');
    vi.stubEnv('VITE_BROKER_NAME', '');
    expect(legacyBrokerDisplayName('https://broker.example')).toBe('pinned-routing');
    expect(brokerDisplayName('https://broker.example')).toBe('Broker');
    expect(brokerDisplayName('pinned-routing')).toBe('Broker');
  });
  it('collects configured and stored caption IDs for a case-insensitive owner', () => {
    vi.stubEnv('VITE_BROKER_ID', 'desk');
    vi.stubEnv('VITE_FEED_BROKER_ID', 'configured-feed');
    vi.stubEnv('VITE_DEFAULT_MT5_SERVER', 'Desk-Live');
    localStorage.setItem('broker_id', 'Desk');
    localStorage.setItem('feed_broker_id', 'stored-feed');
    localStorage.setItem('rtx_broker_caption_feed_id', 'selected-feed');

    expect(getBrokerCaptionRoutingIds('DESK').filter(Boolean)).toEqual([
      'DESK', 'configured-feed', 'stored-feed', 'selected-feed', 'Desk-Live',
    ]);
    expect(getBrokerCaptionRoutingIds('other').filter(Boolean)).toEqual(['other']);
    expect(getBrokerCaptionOwnerRoutingIds('DESK').filter(Boolean)).toEqual(['DESK']);
  });
  it.each([
    [[], 'Pinned Fixture Markets'],
    [['Pinned Fixture Markets'], 'Broker'],
  ])('screens an explicitly published pinned name matching the default server (%j)', (lookupOnlyHandles, expected) => {
    const runtime = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };
    runtime.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web',
      BROKER_ID: 'explicit-owner',
      BROKER_NAME: 'Pinned Fixture Markets',
      DEFAULT_MT5_SERVER: 'Pinned Fixture Markets',
      API_HOST: 'https://pinned.example',
      WS_HOST: 'wss://pinned.example',
      DISCOVERY_BASE_URL: 'https://pinned.example',
      BROKER_LOOKUP_ONLY_HANDLES: lookupOnlyHandles,
    };
    try {
      expect(brokerDisplayName('https://pinned.example')).toBe(expected);
    } finally {
      delete runtime.__RTX_RUNTIME_CONFIG__;
    }
  });
  it('uses the full directory name for a URL without needing a logo', () => {
    expect(brokerDisplayName('https://service.achieverfinancials.com', 'Achiever Financials')).toBe('Achiever Financials');
  });
  it('uses matching stored session metadata with normalized trailing slashes', () => {
    localStorage.setItem('server_url', 'https://service.achieverfinancials.com/');
    localStorage.setItem('broker_name', 'Achiever Financials');
    expect(brokerDisplayName('https://service.achieverfinancials.com')).toBe('Achiever Financials');
  });
  it('never applies one broker name to a different saved broker', () => {
    localStorage.setItem('server_url', 'https://first.example');
    localStorage.setItem('broker_name', 'First Broker');
    expect(brokerDisplayName('https://second.example')).toBe('Broker');
    expect(brokerDisplayName('https://second.example', 'Second Broker')).toBe('Second Broker');
  });
  it('does not relabel a selected desktop broker as the configured default broker', () => {
    vi.stubEnv('VITE_BACKEND_TARGET', 'electron');
    vi.stubEnv('VITE_BACKEND_URL', 'https://service.achieverfinancials.com');
    vi.stubEnv('VITE_WS_HOST', 'wss://service.achieverfinancials.com');
    vi.stubEnv('VITE_BROKER_ID', 'achiever-financials');
    vi.stubEnv('VITE_BROKER_ID', 'achiever-financials');
    vi.stubEnv('VITE_DEFAULT_MT5_SERVER', 'Achiever Financials');
    expect(brokerDisplayName('https://nexa.orrnn.com')).toBe('Broker');
  });
  it.each([
    ['cached-owner', 'https://cached.example', 'Cached Desk Markets', 'Cached Desk Markets'],
    ['Cached-Owner', 'https://cached.example', 'Cached Desk Markets', 'Broker'],
    ['cached-owner', 'https://cached.example/wrong-path', 'Cached Desk Markets', 'Broker'],
    ['cached-owner', 'https://cached.example', undefined, 'Broker'],
  ])('screens the desktop presentation cache for %s at %s', (brokerId, serverUrl, displayName, expected) => {
    vi.stubEnv('VITE_BACKEND_TARGET', 'electron');
    localStorage.setItem('broker_id', 'cached-owner');
    localStorage.setItem('server_url', 'https://cached.example');
    localStorage.setItem('rtx_broker_presentation_v1', JSON.stringify({
      brokerId, serverUrl, displayName, brokerName: 'Unverified Cached Route',
    }));
    expect(brokerDisplayName('cached-owner')).toBe(expected);
  });
  it('does not display URL-shaped name metadata and preserves existing named servers', () => {
    expect(brokerDisplayName('https://broker.example', 'https://broker.example')).toBe('Broker');
    expect(brokerDisplayName('Named Broker')).toBe('Named Broker');
  });
});
