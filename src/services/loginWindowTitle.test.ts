import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_TITLE } from './brokerDisplayName';
import { applyBrokerChrome, applyGuestBrokerChrome, applyTerminalWindowTitle, brokerCaptionScopeMatches, getBrokerChrome } from './brokerChrome';
import { rememberBrokerRoutingMetadata } from './brokerRoutingHandles';

afterEach(() => {
  applyBrokerChrome({});
  vi.unstubAllGlobals();
});

describe('terminal window caption', () => {
  it.each(['browser', 'Electron', 'WebView2'])('follows boot, sign-in, authentication and logout in %s', (host) => {
    const setTitle = vi.fn().mockResolvedValue(undefined);
    if (host === 'Electron') vi.stubGlobal('electron', { window: { setTitle } });
    if (host === 'WebView2') vi.stubGlobal('rtx5SetDesktopTitle', setTitle);

    expect(applyTerminalWindowTitle()).toBe(PLATFORM_TITLE);
    expect(document.title).toBe(PLATFORM_TITLE);

    const selected = { brokerId: 'fixture-routing', brokerName: 'Fixture Markets' };
    applyBrokerChrome({ ...selected, updateLoginTitle: true });
    expect(document.title).toBe(PLATFORM_TITLE);

    const authenticatedTitle = `${PLATFORM_TITLE} - Fixture Markets`;
    expect(applyTerminalWindowTitle(selected)).toBe(authenticatedTitle);
    expect(document.title).toBe(authenticatedTitle);

    applyGuestBrokerChrome();
    expect(document.title).toBe(PLATFORM_TITLE);
    if (host !== 'browser') expect(setTitle.mock.calls).toEqual([[PLATFORM_TITLE], [PLATFORM_TITLE], [authenticatedTitle], [PLATFORM_TITLE]]);
  });

  it.each([
    { brokerId: 'fixture-routing', brokerName: 'fixture-routing' },
    { brokerId: 'fixture-routing', brokerName: 'Fixture-Feed', feedBrokerIds: ['fixture-feed'] },
    { brokerId: '', brokerName: '' },
  ])('uses the placeholder for an authenticated broker with no display name', (broker) => {
    expect(applyTerminalWindowTitle(broker)).toBe(`${PLATFORM_TITLE} - Broker`);
  });

  it.each([
    ['AnimeshFX-Live', 'Broker'],
    ['FXTrust-TCP-Live', 'Broker'],
    ['Alpha-Live (192.0.2.1:4443)', 'Broker'],
    ['Alpha Markets', 'Alpha Markets'],
    ['Broker (UK)', 'Broker (UK)'],
  ])('screens a historical authenticated caption %s', (brokerName, caption) => {
    rememberBrokerRoutingMetadata({ lookupOnlyHandles: ['AnimeshFX-Live', 'FXTrust-TCP-Live', 'Alpha-Live'] });
    const setTitle = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('rtx5SetDesktopTitle', setTitle);

    expect(applyTerminalWindowTitle({ brokerId: 'other-owner', brokerName })).toBe(`${PLATFORM_TITLE} - ${caption}`);
    expect(document.title).toBe(`${PLATFORM_TITLE} - ${caption}`);
    expect(setTitle).toHaveBeenCalledWith(`${PLATFORM_TITLE} - ${caption}`);
  });

  it.each([
    ['old-id', 'https://old.example', true],
    ['other-id', 'https://old.example', false],
    ['old-id', 'https://other.example', false],
  ])('allows a caption refresh only for the committed owner and endpoint (%s at %s)', (brokerId, serverUrl, expected) => {
    const committed = { brokerId: 'old-id', serverUrl: 'https://old.example' };
    expect(brokerCaptionScopeMatches(committed, { brokerId, serverUrl })).toBe(expected);
  });

  it('restores the platform caption when logout retains a configured broker selection', () => {
    vi.stubGlobal('__RTX_RUNTIME_CONFIG__', {
      BACKEND_TARGET: 'web',
      BROKER_ID: 'fixture',
      BROKER_NAME: 'Fixture Markets',
      API_HOST: 'https://fixture.example',
      WS_HOST: 'wss://fixture.example',
      DEFAULT_MT5_SERVER: 'Fixture Markets',
    });
    applyTerminalWindowTitle({ brokerId: 'other-route', brokerName: 'Other Markets' });
    applyGuestBrokerChrome();
    expect(getBrokerChrome().brokerId).toBe('fixture');
    expect(document.title).toBe(PLATFORM_TITLE);
  });

  it('keeps the legacy routing alias out of guest chrome', () => {
    vi.stubGlobal('__RTX_RUNTIME_CONFIG__', {
      BACKEND_TARGET: 'desktop',
      BROKER_ID: 'fixture-route',
      BROKER_NAME: 'Legacy Alias',
      BROKER_LOOKUP_ALIAS: 'Legacy Alias',
      API_HOST: 'https://fixture.example',
      WS_HOST: 'wss://fixture.example',
      DEFAULT_MT5_SERVER: 'Legacy Alias',
    });
    expect(applyGuestBrokerChrome()).toMatchObject({ brokerId: 'fixture-route', brokerName: '' });
    expect(document.title).toBe(PLATFORM_TITLE);
  });
});
