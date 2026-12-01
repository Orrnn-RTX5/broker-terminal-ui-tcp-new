import { afterEach, describe, expect, it } from 'vitest';
import {
  formatTerminalTitle,
  getWebTerminalTitle,
} from '../hooks/useTerminalTitle';
import { clearKnownBrokerServerName, recordBrokerServerIdentity } from './brokerServerIdentity';

type RuntimeWindow = Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };

const setRuntimeBroker = (brokerName: string) => {
  (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = {
    BACKEND_TARGET: 'web',
    BROKER_ID: 'acme',
    BROKER_NAME: brokerName,
    API_HOST: 'https://acme.example.com',
  };
};

afterEach(() => {
  clearKnownBrokerServerName();
  delete (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__;
});

describe('white-label terminal title (ds-16)', () => {
  it('resolves the broker title from broker config with a neutral fallback', () => {
    setRuntimeBroker('Acme Trading');
    expect(getWebTerminalTitle()).toBe('Acme Trading');

    delete (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__;
    expect(getWebTerminalTitle()).toBe('RTX5 Terminal 64-Bit');
  });

  it('shows each label once: broker name used, server label never repeated', () => {
    // Case A: configured display name — used once, repetitions dropped.
    setRuntimeBroker('Acme Trading');
    const configured = formatTerminalTitle(
      { accountId: '100043', brokerName: 'Acme Trading', marginMode: 'Hedge' },
      'EURUSD',
      'm15',
    );
    expect(configured).toBe('Acme Trading - 100043 - Hedge - EURUSD,M15');
    expect(configured).not.toMatch(/RTX/);

    // Case B: no display name — neutral prefix, server label exactly once.
    delete (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__;
    const fallback = formatTerminalTitle(
      { accountId: '100043', brokerName: 'local-dev', marginMode: 'Hedge' },
      'EURUSD',
      'm15',
    );
    expect(fallback).toBe('RTX5 Terminal 64-Bit - 100043 - local-dev - Hedge - EURUSD,M15');
    expect(fallback.match(/local-dev/g)).toHaveLength(1);
    expect(fallback).toMatch(/^RTX5 Terminal 64-Bit - /);
  });

  it('keeps an explicit name mirrored into DEFAULT_MT5_SERVER by the embedded TCP host', () => {
    (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'desktop',
      BROKER_ID: 'acme',
      BROKER_NAME: 'Acme Broker',
      DEFAULT_MT5_SERVER: 'Acme Broker',
      API_HOST: 'https://acme.example.com',
    };
    recordBrokerServerIdentity({ server_name: 'Generic-Live' });
    expect(getWebTerminalTitle()).toBe('Acme Broker');
    const title = formatTerminalTitle(
      { accountId: '200010', brokerName: 'Acme Broker', marginMode: 'Hedge' },
      'EURUSD',
      'm1',
    );
    expect(title).toBe('Acme Broker - 200010 - Hedge - EURUSD,M1');
  });

  it('masks the owning pinned alias in the status title and formatter', () => {
    (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment',
      BACKEND_TARGET: 'web',
      BROKER_ID: 'primary-routing',
      BROKER_NAME: 'pinned-routing',
      DEFAULT_MT5_SERVER: 'pinned-routing',
      lookupOnlyHandles: ['pinned-routing'],
      API_HOST: 'https://broker.example',
      WS_HOST: 'wss://broker.example',
    };
    expect(getWebTerminalTitle()).toBe('Broker');
    expect(formatTerminalTitle({ accountId: '200010', brokerName: 'PINNED-routing', marginMode: 'Hedge' }, 'EURUSD', 'm1'))
      .toBe('Broker - 200010 - Hedge - EURUSD,M1');
  });

  it('treats the unnamed TCP host fallback as platform branding', () => {
    (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'desktop',
      BROKER_ID: 'primary-routing',
      BROKER_NAME: '',
      DEFAULT_MT5_SERVER: 'RTX5',
    };
    expect(getWebTerminalTitle()).toBe('RTX5 Terminal 64-Bit');
  });
});
