import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanVerifiedBrokerNameForEndpoint } from './brokerNames';
import {
  applyBrokerChrome,
  buildBrokerPresentationUrl,
  getLoginTitle,
  loadBrokerPresentation,
  mergeBrokerPresentation,
  normalizeBrokerPresentationConfig,
  normalizeBrokerThemeColor,
  resolveBrokerPresentationAssetUrl,
} from './brokerPresentation';

describe('broker presentation', () => {
  beforeEach(() => {
    // This suite exercises directory-selected desktop presentation.
    Object.defineProperty(window, 'electron', { configurable: true, value: { window: {} } });
  });
  afterEach(() => {
    applyBrokerChrome({});
    document.title = '';
    vi.unstubAllGlobals();
    delete window.electron;
  });

  it('builds a selected broker config endpoint without changing its server origin', () => {
    expect(buildBrokerPresentationUrl('https://nexa.orrnn.com/', 'Nexa')).toBe(
      'https://nexa.orrnn.com/api/v2/broker/config?broker_id=Nexa',
    );
    expect(buildBrokerPresentationUrl('not a URL', 'Nexa')).toBe('');
  });

  it('resolves relative branding assets onto the selected broker origin and ignores /assets/logo.png placeholder', () => {
    expect(resolveBrokerPresentationAssetUrl('/branding/logo.png', 'https://service.achieverfinancials.com'))
      .toBe('https://service.achieverfinancials.com/branding/logo.png');
    expect(resolveBrokerPresentationAssetUrl('/assets/logo.png', 'https://service.achieverfinancials.com'))
      .toBe('');
    expect(resolveBrokerPresentationAssetUrl('https://assets.example.test/nexa.svg', 'https://nexa.orrnn.com'))
      .toBe('https://assets.example.test/nexa.svg');
  });

  it('accepts only safe configured colours and keeps directory identity when merging', () => {
    expect(normalizeBrokerThemeColor('#6D4AFF')).toBe('#6D4AFF');
    expect(normalizeBrokerThemeColor('rgb(1, 2, 3)')).toBe('');
    expect(normalizeBrokerPresentationConfig({
      logo_url: 'https://assets.example.test/nexa.svg',
      theme_color: 'linear-gradient(red, blue)',
    })).toEqual({ logo_url: 'https://assets.example.test/nexa.svg' });
    expect(normalizeBrokerPresentationConfig({
      broker_name: 'Achiever Financials',
      logo_url: '/branding/logo.png',
      theme_color: '#1a73e8',
    }, 'https://service.achieverfinancials.com')).toEqual({
      broker_name: 'Achiever Financials',
      logo_url: 'https://service.achieverfinancials.com/branding/logo.png',
      theme_color: '#1a73e8',
    });
    expect(normalizeBrokerPresentationConfig({
      broker_name: 'Achiever Financials',
      logo_url: '/assets/logo.png',
      theme_color: '#1a73e8',
    }, 'https://service.achieverfinancials.com')).toEqual({
      broker_name: 'Achiever Financials',
      theme_color: '#1a73e8',
    });
    expect(normalizeBrokerPresentationConfig({ broker_name: 'Broker', logo_url: '/assets/logo.png', theme_color: '' })).toBeNull();

    const broker = {
      broker_id: 'Nexa',
      broker_name: 'Nexa',
      server_url: 'https://nexa.orrnn.com',
      logo_url: 'https://directory.example.test/nexa.ico',
    };
    expect(mergeBrokerPresentation(broker, { theme_color: '#6D4AFF' })).toEqual({
      ...broker,
      theme_color: '#6D4AFF',
    });
    expect(mergeBrokerPresentation(broker, { broker_name: 'Nexa Markets' })).toEqual({
      ...broker,
      broker_name: 'Nexa Markets',
      displayName: 'Nexa Markets',
    });
  });

  it('loads optional branding from the broker selected in the desktop directory', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      broker_name: 'Nexa',
      lookup_alias: 'Presentation Route',
      server_url: 'https://ignored.example',
      logo_url: 'https://assets.example.test/nexa.svg',
      theme_color: '#6D4AFF',
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadBrokerPresentation({
      broker_id: 'nexa-routing',
      server_url: 'https://nexa.orrnn.com',
    })).resolves.toEqual({
      broker_name: 'Nexa',
      logo_url: 'https://assets.example.test/nexa.svg',
      theme_color: '#6D4AFF',
      owner: {
        brokerId: 'nexa-routing',
        serverUrl: 'https://nexa.orrnn.com/api/v2/broker/config?broker_id=nexa-routing',
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://nexa.orrnn.com/api/v2/broker/config?broker_id=nexa-routing',
      expect.objectContaining({ cache: 'no-store' }),
    );
    expect(cleanVerifiedBrokerNameForEndpoint('Presentation Route', 'nexa-routing', 'https://nexa.orrnn.com')).toBe('');
    expect(cleanVerifiedBrokerNameForEndpoint('Presentation Route', 'nexa-routing', 'https://ignored.example')).toBe('Presentation Route');
    expect(cleanVerifiedBrokerNameForEndpoint('Presentation Route', 'other-owner', 'https://nexa.orrnn.com')).toBe('Presentation Route');
  });

  it.each([
    ['case-sensitive-owner', 'https://owner.example', 'Public Markets', 'Public Markets'],
    ['Case-Sensitive-Owner', 'https://owner.example', 'Public Markets', undefined],
    ['case-sensitive-owner', 'https://owner.example/other', 'Public Markets', undefined],
    ['case-sensitive-owner', 'https://owner.example', 'Desk Legacy Route', undefined],
  ])('screens hydrated names for owner %s at %s', (brokerId, serverUrl, name, expected) => {
    const row = {
      broker_id: 'case-sensitive-owner',
      broker_name: 'Desk Legacy Route',
      lookup_alias: 'Desk Legacy Route',
      server_url: 'https://owner.example',
      tcp_addr: '127.0.0.1:4443',
    };
    const hydrated = mergeBrokerPresentation<typeof row & { displayName?: string }>(row, {
      broker_name: name,
      owner: { brokerId, serverUrl: buildBrokerPresentationUrl(serverUrl, brokerId) },
    });
    expect(hydrated.displayName).toBe(expected);
    expect(hydrated.broker_name).toBe(row.broker_name);
  });

  it('paints selected-broker chrome onto the desktop document without changing routing', () => {
    applyBrokerChrome({
      brokerId: 'nexa-routing',
      brokerName: 'Nexa',
      logoUrl: 'https://directory.example.test/nexa.ico',
      themeColor: '#6D4AFF',
      updateLoginTitle: true,
    });

    expect(document.documentElement).toHaveAttribute('data-broker-id', 'nexa-routing');
    expect(document.documentElement).toHaveStyle('--rtx-broker-accent: #6D4AFF');
    expect(document.title).toBe('RTX5 Terminal 64-Bit');

    applyBrokerChrome({
      brokerId: 'gta_broker',
      brokerName: 'Grow Trading Academy',
      updateLoginTitle: true,
    });
    expect(document.documentElement).toHaveAttribute('data-broker-id', 'gta_broker');
    expect(document.documentElement.style.getPropertyValue('--rtx-broker-accent')).toBe('');
    expect(document.title).toBe('RTX5 Terminal 64-Bit');
  });

  it('shows the platform title before a broker is selected, even when runtime config names one (ds-16)', () => {
    const runtimeWindow = window as unknown as Record<string, unknown>;
    const previous = runtimeWindow.__RTX_RUNTIME_CONFIG__;
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web',
      BROKER_ID: 'acme',
      BROKER_NAME: 'Acme Trading',
      API_HOST: 'https://acme.example.com',
    };
    try {
      // Before selection: platform title only. The runtime BROKER_NAME is not used for the window title.
      expect(getLoginTitle()).toBe('RTX5 Terminal 64-Bit');
      applyBrokerChrome({ brokerId: '', brokerName: '', updateLoginTitle: true });
      expect(document.title).toBe('RTX5 Terminal 64-Bit');
      // A selected broker changes the sign-in heading and leaves the platform caption in place.
      applyBrokerChrome({ brokerId: 'acme', brokerName: 'Acme Trading', updateLoginTitle: true });
      expect(document.title).toBe('RTX5 Terminal 64-Bit');
    } finally {
      if (previous === undefined) delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
      else runtimeWindow.__RTX_RUNTIME_CONFIG__ = previous;
    }
    delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
    expect(getLoginTitle()).toBe('RTX5 Terminal 64-Bit');
    expect(getLoginTitle()).toMatch(/RTX5/);
  });

  it('keeps the RTX5 browser tab favicon across all brokers in local and deployment', () => {
    document.querySelectorAll('link[rel~="icon"]').forEach(link => link.remove());
    const icon = document.createElement('link');
    icon.rel = 'icon';
    icon.type = 'image/png';
    icon.setAttribute('href', '/favicon.png');
    document.head.appendChild(icon);
    applyBrokerChrome({ brokerId: 'broker-a', logoUrl: 'https://broker-a.example/logo.svg' });
    expect(icon).toHaveAttribute('href', '/favicon.png');
    expect(icon).toHaveAttribute('type', 'image/png');
    applyBrokerChrome({ brokerId: 'broker-b', logoUrl: 'https://broker-b.example/logo.ico' });
    expect(icon).toHaveAttribute('href', '/favicon.png');
    expect(icon).toHaveAttribute('type', 'image/png');
    applyBrokerChrome({});
    expect(icon).toHaveAttribute('href', '/favicon.png');
    expect(icon).toHaveAttribute('type', 'image/png');
    icon.remove();
  });
});
