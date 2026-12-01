// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useActiveBrokerBrand } from './useActiveBrokerBrand';
import { applyBrokerChrome, applyTerminalWindowTitle } from '../services/brokerPresentation';
import { rememberBrokerRoutingMetadata } from '../services/brokerRoutingHandles';
import { commitBrokerAccountSessionScope, persistBrokerSessionDiscovery } from '../services/brokerSession';
import { formatTerminalTitle } from './useTerminalTitle';
import { brokerV2Api } from '../api/trade';
import { configApi } from '../services/api';
import * as brokerDirectory from '../services/brokerDirectory';

const originalRuntimeConfig = (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;

describe('useActiveBrokerBrand', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    applyBrokerChrome({});
    vi.spyOn(configApi, 'getConfig').mockResolvedValue({
      brokerName: 'Broker',
      priceFeedLP: '',
      executionMode: '',
      defaultLeverage: 100,
      defaultBalance: 0,
      marginMode: '',
      maxTicksPerSymbol: 0,
    } as never);
    vi.spyOn(brokerV2Api, 'getServers').mockResolvedValue([]);
    vi.spyOn(brokerV2Api, 'getBrokers').mockResolvedValue({ brokers: [], count: 0 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    applyBrokerChrome({});
    if (originalRuntimeConfig === undefined) {
      delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
    } else {
      (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = originalRuntimeConfig;
    }
  });

  it('updates live when broker chrome broadcasts a new logo and ignores cross-broker chrome', async () => {
    localStorage.setItem('broker_id', 'orrnn');
    localStorage.setItem('broker_name', 'Orrnn');
    localStorage.setItem('logo_url', 'https://orrnn.example/api/v1/brokers/orrnn/logo?v=111111');

    const { result } = renderHook(() => useActiveBrokerBrand({ symbol: 'BTCUSD' }));
    expect(result.current.logoUrl).toBe('https://orrnn.example/api/v1/brokers/orrnn/logo?v=111111');

    act(() => {
      applyBrokerChrome({
        brokerId: 'orrnn',
        brokerName: 'Orrnn',
        logoUrl: 'https://orrnn.example/api/v1/brokers/orrnn/logo?v=222222',
      });
    });

    await waitFor(() => {
      expect(result.current.logoUrl).toBe('https://orrnn.example/api/v1/brokers/orrnn/logo?v=222222');
    });
  });

  it('updates live in deployed web mode (BACKEND_TARGET=web) when server metadata changes even with unversioned BROKER_LOGO_URL', async () => {
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment',
      BACKEND_TARGET: 'web',
      API_HOST: 'https://broker.example',
      WS_HOST: 'wss://broker.example',
      BROKER_ID: 'orrnn',
      BROKER_NAME: 'Orrnn',
      DEFAULT_MT5_SERVER: 'Orrnn-Live',
      BROKER_LOGO_URL: 'https://broker.example/api/v1/brokers/orrnn/logo',
    };
    localStorage.setItem('broker_id', 'orrnn');
    localStorage.setItem('logo_url', 'https://broker.example/api/v1/brokers/orrnn/logo?v=oldhash');
    let currentServerLogo = 'https://broker.example/api/v1/brokers/orrnn/logo?v=oldhash';
    vi.mocked(brokerV2Api.getServers).mockImplementation(async () => [{
      broker_id: 'orrnn',
      broker_name: 'Orrnn',
      server: 'Orrnn',
      server_url: 'https://broker.example',
      logo_url: currentServerLogo,
    } as never]);

    const { result } = renderHook(() => useActiveBrokerBrand({ symbol: 'BTCUSD' }));
    await waitFor(() => {
      expect(result.current.logoUrl).toBe('https://broker.example/api/v1/brokers/orrnn/logo?v=oldhash');
    });

    currentServerLogo = 'https://broker.example/api/v1/brokers/orrnn/logo?v=newhash';
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 240_000);
    try {
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      await waitFor(() => {
        expect(result.current.logoUrl).toBe('https://broker.example/api/v1/brokers/orrnn/logo?v=newhash');
      });
    } finally {
      dateNowSpy.mockRestore();
    }
  });

  it('masks an existing label after the same broker learns its feed ID', () => {
    const brokerId = 'primary-route';
    const feedId = 'quotes-route';
    localStorage.setItem('broker_id', brokerId);
    const { result, rerender } = renderHook(() => useActiveBrokerBrand({ accountBrokerName: feedId }));
    expect(result.current.brokerName).toBe(feedId);

    localStorage.setItem('feed_broker_id', feedId);
    // Render code reads storage once per change; another tab announces its write with a storage event.
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'feed_broker_id', newValue: feedId })); });
    rerender();
    expect(result.current.brokerName).toBe('Broker');
  });

  it('keeps a display name that belongs to a case-distinct broker as a feed ID', () => {
    const label = 'display-name';
    localStorage.setItem('broker_id', 'Client-A');
    vi.spyOn(brokerDirectory, 'getCachedBrokerDirectory').mockReturnValue([
      { broker_id: 'client-a', feed_broker_id: label },
    ]);
    const { result } = renderHook(() => useActiveBrokerBrand({ accountBrokerName: label }));
    expect(result.current.brokerName).toBe(label);
  });

  it('keeps a verified public name across authenticated chrome when another broker uses it as an alias', async () => {
    const brokerId = 'public-brand-route';
    const serverUrl = 'https://public-brand.example';
    const brokerName = 'Public Branding Markets';
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web', API_HOST: serverUrl, BROKER_ID: brokerId,
    };
    localStorage.setItem('broker_id', brokerId);
    commitBrokerAccountSessionScope({ authenticated: true, brokerId, serverUrl, accountId: '4242' });
    rememberBrokerRoutingMetadata(
      { broker_id: 'other-brand-route', server_url: 'https://other-brand.example', lookup_alias: brokerName },
      { broker_id: brokerId, server_url: `${serverUrl}/other`, lookup_alias: brokerName },
    );
    vi.mocked(configApi.getConfig).mockResolvedValue({ broker_id: brokerId, broker_name: brokerName } as never);
    const { result, unmount } = renderHook(() => useActiveBrokerBrand());

    try {
      await waitFor(() => expect(result.current.brokerInfo.explicitBrokerName).toBe(brokerName));
      expect(result.current.brokerName).toBe(brokerName);
      expect(result.current.brandTitle).toBe(brokerName);
      expect(result.current.verifiedBrokerName).toBe(brokerName);
      expect(formatTerminalTitle({
        ...result.current.brokerInfo,
        brokerName: result.current.brokerName,
        explicitBrokerName: result.current.verifiedBrokerName,
      }, 'EURUSD', 'm1', undefined, result.current.captionRoutingIds)).toContain(brokerName);
      const caption = { brokerId, brokerName, serverUrl, verifiedName: true };
      expect(applyBrokerChrome(caption).brokerName).toBe(brokerName);
      expect(applyTerminalWindowTitle(caption)).toBe(brokerName);
    } finally {
      unmount();
      commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    }
  });

  it.each([true, false])('uses the authenticated sign-in caption while metadata is pending only for the matching endpoint (%s)', sameEndpoint => {
    const brokerId = 'signed-in-brand-route';
    const serverUrl = 'https://signed-in-brand.example';
    const brokerName = 'Signed In Markets';
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = { BACKEND_TARGET: 'desktop' };
    vi.mocked(configApi.getConfig).mockImplementation(() => new Promise<never>(() => undefined));
    rememberBrokerRoutingMetadata({ broker_id: 'another-brand-route', server_url: 'https://another-brand.example', lookup_alias: brokerName });
    persistBrokerSessionDiscovery({ broker_id: brokerId, server_url: serverUrl, token: 'accepted-fixture-token' }, {
      captionBrokerName: brokerName, publishedCaptionScope: { brokerId, serverUrl }, notifySessionChange: false,
    });
    commitBrokerAccountSessionScope({
      authenticated: true, brokerId, accountId: '4242', serverUrl: sameEndpoint ? serverUrl : `${serverUrl}/other`,
    });
    const { result, unmount } = renderHook(() => useActiveBrokerBrand());

    try {
      expect(result.current.verifiedBrokerName).toBe(sameEndpoint ? brokerName : undefined);
      expect(result.current.brokerName).toBe(sameEndpoint ? brokerName : 'Broker');
      expect(result.current.brandTitle).toBe(sameEndpoint ? brokerName : 'Broker');
    } finally {
      unmount();
      commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    }
  });
});
