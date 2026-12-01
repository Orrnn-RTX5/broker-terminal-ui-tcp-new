import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BrokerLogoImage,
  buildBrokerLogoCandidates,
  normalizeSameOriginHttpsUrl,
  shouldPreferDynamicLogoOverConfigured,
} from './BrokerLogoImage';

const testBroker = {
  broker_id: 'TEST',
  broker_name: 'TEST',
  server_url: 'https://fxtrustbrokerbackend.orrnn.com',
  logo_url: '/branding/broker-logo.png',
};

describe('BrokerLogoImage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses explicit deployment branding before stale broker metadata and keeps retries', () => {
    vi.stubGlobal('__RTX_RUNTIME_CONFIG__', {
      CONFIG_SOURCE: 'deployment', API_HOST: testBroker.server_url,
      WS_HOST: 'wss://fxtrustbrokerbackend.orrnn.com', BROKER_ID: testBroker.broker_id,
      DEFAULT_MT5_SERVER: 'TEST-Live', DISCOVERY_BASE_URL: 'https://directory.example',
      BROKER_LOGO_URL: 'https://branding.example/current-logo.png',
    });
    render(<BrokerLogoImage broker={testBroker} alt="TEST broker logo" />);
    expect(screen.getByRole('img', { name: 'TEST broker logo' }))
      .toHaveAttribute('src', 'https://branding.example/current-logo.png');
    fireEvent.error(screen.getByRole('img', { name: 'TEST broker logo' }));
    expect(screen.getByRole('img', { name: 'TEST broker logo' }))
      .toHaveAttribute('src', `${testBroker.server_url}/branding/broker-logo.png`);
  });

  it('never applies deployment branding to another broker or a desktop selection', () => {
    vi.stubGlobal('__RTX_RUNTIME_CONFIG__', {
      CONFIG_SOURCE: 'deployment', API_HOST: testBroker.server_url,
      WS_HOST: 'wss://fxtrustbrokerbackend.orrnn.com', BROKER_ID: testBroker.broker_id,
      DEFAULT_MT5_SERVER: 'TEST-Live', DISCOVERY_BASE_URL: 'https://directory.example',
      BROKER_LOGO_URL: 'https://branding.example/current-logo.png',
    });
    expect(buildBrokerLogoCandidates({ broker_id: 'OTHER', logo_url: 'https://other.example/logo.png' }))
      .not.toContain('https://branding.example/current-logo.png');
    vi.stubGlobal('electron', { window: {} });
    expect(buildBrokerLogoCandidates(testBroker)).not.toContain('https://branding.example/current-logo.png');
  });

  it('resolves a relative broker logo and retains the discovery logo as its next source', () => {
    expect(buildBrokerLogoCandidates(
      testBroker,
      'https://fxtrustsuperbackned.orrnn.com',
      '/brand/terminal-icon.png',
    )).toEqual([
      'https://fxtrustbrokerbackend.orrnn.com/branding/broker-logo.png',
      'https://fxtrustsuperbackned.orrnn.com/api/v1/brokers/TEST/logo',
      '/brand/terminal-icon.png',
    ]);
  });

  it('treats /assets/logo.png and generic /brand/terminal-icon.png as placeholders and falls back to /api/v1/brokers/:id/logo', () => {
    expect(buildBrokerLogoCandidates(
      { ...testBroker, logo_url: '/assets/logo.png' },
      'https://fxtrustsuperbackned.orrnn.com',
      '/brand/terminal-icon.png',
    )).toEqual([
      'https://fxtrustsuperbackned.orrnn.com/api/v1/brokers/TEST/logo',
      '/brand/terminal-icon.png',
    ]);
    expect(buildBrokerLogoCandidates(
      { ...testBroker, logo_url: 'http://127.0.0.1:18403/brand/terminal-icon.png' },
      'http://127.0.0.1:18403',
      '/brand/terminal-icon.png',
    )).toEqual([
      'http://127.0.0.1:18403/api/v1/brokers/TEST/logo',
      '/brand/terminal-icon.png',
    ]);
  });

  it('advances to another source instead of leaving a broken image', () => {
    vi.stubGlobal('__RTX_RUNTIME_CONFIG__', {
      CONFIG_SOURCE: 'deployment',
      API_HOST: testBroker.server_url,
      WS_HOST: 'wss://fxtrustbrokerbackend.orrnn.com',
      BROKER_ID: testBroker.broker_id,
      DEFAULT_MT5_SERVER: 'TEST-Live',
      DISCOVERY_BASE_URL: 'https://directory.example',
    });
    render(<BrokerLogoImage broker={{
      ...testBroker,
      logo_url: 'https://assets.example.test/missing.png',
    }} alt="TEST broker logo" />);

    const image = screen.getByRole('img', { name: 'TEST broker logo' });
    expect(image).toHaveAttribute('src', 'https://assets.example.test/missing.png');

    fireEvent.error(image);
    expect(screen.getByRole('img', { name: 'TEST broker logo' })).toHaveAttribute(
      'src',
      expect.stringContaining('/api/v1/brokers/TEST/logo'),
    );

    // A broker slot never falls back to the RTX5 app icon: once every source failed, the caller's letter renders.
    fireEvent.error(screen.getByRole('img', { name: 'TEST broker logo' }));
    expect(screen.queryByRole('img', { name: 'TEST broker logo' })).toBeNull();
  });

  it('shows the RTX5 app icon only when no broker is passed (pre-login)', () => {
    render(<BrokerLogoImage broker={null} alt="Platform logo" />);
    expect(screen.getByRole('img', { name: 'Platform logo' })).toHaveAttribute(
      'src',
      expect.stringContaining('/brand/terminal-icon.png'),
    );
  });

  it('requests a broker-only logo from the same-origin terminal host', () => {
    const url = `${window.location.origin}/api/v2/brokers/broker-a/logo?v=abc`;
    render(<BrokerLogoImage broker={{ broker_id: 'broker-a', logo_url: url }} alt="Broker logo" />);
    expect(screen.getByRole('img', { name: 'Broker logo' })).toHaveAttribute('src', `${url}&fallback=none`);
  });

  it('shows a newly selected broker immediately after the previous logo failed', () => {
    const { rerender } = render(<BrokerLogoImage broker={{ broker_id: 'broker-a', logo_url: 'https://broker-a.example/logo.png' }} alt="Active broker" />);
    fireEvent.error(screen.getByRole('img', { name: 'Active broker' }));
    rerender(<BrokerLogoImage broker={{ broker_id: 'broker-b', logo_url: 'https://broker-b.example/logo.svg' }} alt="Active broker" />);
    expect(screen.getByRole('img', { name: 'Active broker' })).toHaveAttribute('src', 'https://broker-b.example/logo.svg');
  });

  it('prefers live versioned broker logo updates over static unversioned deployment BROKER_LOGO_URL on the same route', () => {
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment',
      BACKEND_TARGET: 'web',
      API_HOST: 'https://broker.example',
      WS_HOST: 'wss://broker.example',
      BROKER_ID: testBroker.broker_id,
      DEFAULT_MT5_SERVER: 'Test-Live',
      BROKER_LOGO_URL: 'https://broker.example/api/v1/brokers/TEST/logo',
    };

    const versionedUrl = 'https://broker.example/api/v1/brokers/TEST/logo?v=abc123def456';
    expect(shouldPreferDynamicLogoOverConfigured(
      'https://broker.example/api/v1/brokers/TEST/logo',
      versionedUrl,
    )).toBe(true);

    const candidates = buildBrokerLogoCandidates({
      ...testBroker,
      logo_url: versionedUrl,
    });
    expect(candidates[0]).toBe(versionedUrl);
  });

  it('upgrades same-host http:// logo URLs to https:// on HTTPS pages without mutating cross-origin URLs', () => {
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('https://terminal.orrnn.com/'),
    });
    try {
      expect(normalizeSameOriginHttpsUrl('http://terminal.orrnn.com/api/v1/brokers/orrnn/logo?v=abc'))
        .toBe('https://terminal.orrnn.com/api/v1/brokers/orrnn/logo?v=abc');
      expect(normalizeSameOriginHttpsUrl('http://127.0.0.1:18403/api/v1/brokers/orrnn/logo'))
        .toBe('http://127.0.0.1:18403/api/v1/brokers/orrnn/logo');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    }
  });
});
