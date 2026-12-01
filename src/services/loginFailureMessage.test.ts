import { describe, expect, it } from 'vitest';
import { rememberBrokerRoutingHandles } from './brokerRoutingHandles';
import { getLoginFailureMessage } from './loginFailureMessage';

describe('login failure messages', () => {
  it.each([
    [401, 'Rejected by desk-route', 'Rejected by Broker'],
    [503, 'Unavailable at desk-route', 'Unavailable at Broker'],
    [400, 'Login rejected for DESK-ROUTE.', 'Login rejected for Broker.'],
    [400, 'Login rejected for Fixture Private-Live.', 'Login rejected for Broker.'],
    [403, 'Public demo registration is disabled', 'Public demo registration is disabled'],
    [503, 'Demo registration is not configured for this broker', 'Demo registration is not configured for this broker'],
    [403, 'Demo account creation is disabled for this server.', 'Demo account creation is disabled for this server.'],
    [403, 'This account has been disabled', 'This account has been disabled'],
    [403, 'Trading account is no longer active', 'Trading account is no longer active'],
    [400, 'Policy requires an additional authorization step.', 'Policy requires an additional authorization step.'],
    [undefined, 'Invalid credentials', 'Localized: Authentication failed'],
    [undefined, 'Invalid login', 'Localized: Authentication failed'],
    [401, 'Authentication failed', 'Localized: Authentication failed'],
    [401, 'HTTP Error: 401', 'Localized: Authentication failed'],
    [403, 'HTTP Error: 403', 'Localized: Authentication failed'],
    [403, '', 'Localized: Authentication failed'],
    [502, 'Bad Gateway', 'Localized: Broker temporarily unavailable'],
    [503, 'HTTP Error: 503', 'Localized: Broker temporarily unavailable'],
    [504, 'Gateway Timeout', 'Localized: Broker temporarily unavailable'],
    [0, 'Failed to fetch', 'Localized: Broker temporarily unavailable'],
    [undefined, 'Please select a broker server.', 'Localized: Please select a broker server.'],
    [401, "Broker 'desk-route' not found", 'Localized: Broker temporarily unavailable'],
    [undefined, "Broker 'directory-route' not found", 'Localized: Broker temporarily unavailable'],
    [undefined, 'Broker "directory-route" not found.', 'Localized: Broker temporarily unavailable'],
    [undefined, 'Broker directory-route not found', 'Localized: Broker temporarily unavailable'],
    [undefined, 'Broker Fixture Private-Live not found', 'Localized: Broker temporarily unavailable'],
  ])('screens or localizes status %s and %s', (status, message, expected) => {
    rememberBrokerRoutingHandles('desk-route', 'Fixture Private-Live');
    expect(getLoginFailureMessage(Object.assign(new Error(message), { status }), key => 'Localized: ' + key))
      .toBe(expected);
  });

  it('replaces a routing handle mid-sentence with the screened public name or Broker and keeps the rest of the sentence', () => {
    rememberBrokerRoutingHandles('unrelated-route');
    expect(getLoginFailureMessage(
      Object.assign(new Error('Account on local-route is suspended; contact support.'), { status: 403 }),
      key => 'Localized: ' + key,
      { fallback: 'Failed to create demo account', routingHandles: ['local-route'], brokerName: 'Public Desk' },
    )).toBe('Account on Public Desk is suspended; contact support.');

    expect(getLoginFailureMessage(
      new Error('Registration rejected by local-route; unrelated-route is offline.'),
      key => 'Localized: ' + key,
      { fallback: 'Failed to create demo account', routingHandles: ['local-route'], brokerName: 'Public Desk' },
    )).toBe('Registration rejected by Public Desk; Broker is offline.');

    expect(getLoginFailureMessage(
      new Error('Registration rejected by local-route.'),
      key => 'Localized: ' + key,
      { fallback: 'Failed to create demo account', routingHandles: ['local-route'], brokerName: 'local-route' },
    )).toBe('Registration rejected by Broker.');
  });

  it('never alters ordinary prose containing the word broker even if registered as a handle', () => {
    rememberBrokerRoutingHandles('broker');
    expect(getLoginFailureMessage(
      Object.assign(new Error('Demo registration is not configured for this broker'), { status: 503 }),
      key => 'Localized: ' + key,
      { routingHandles: ['broker'], brokerName: 'Public Desk' },
    )).toBe('Demo registration is not configured for this broker');
  });

  it('never rewrites the verified public name when a routing id is one word of it', () => {
    rememberBrokerRoutingHandles('acme');
    const opts = { routingHandles: ['acme'], brokerName: 'Acme Markets' };
    const tr = (key: string) => 'Localized: ' + key;
    expect(getLoginFailureMessage(
      Object.assign(new Error('Account on Acme Markets is suspended'), { status: 403 }), tr, opts,
    )).toBe('Account on Acme Markets is suspended');
    expect(getLoginFailureMessage(
      new Error('Rejected by acme; ACME MARKETS is offline and acme again.'), tr, opts,
    )).toBe('Rejected by Acme Markets; ACME MARKETS is offline and Acme Markets again.');
    // not an owner handle: the name is still protected, the bare id becomes Broker
    expect(getLoginFailureMessage(
      new Error('Account on Acme Markets is suspended, acme says no'), tr,
      { routingHandles: ['other-route'], brokerName: 'Acme Markets' },
    )).toBe('Account on Acme Markets is suspended, Broker says no');
  });

  it('keeps the earlier probes after name protection', () => {
    rememberBrokerRoutingHandles('desk-feed', 'FXTrust-TCP-Live');
    const tr = (key: string) => 'Localized: ' + key;
    expect(getLoginFailureMessage(new Error("Broker 'desk-feed' not found"), tr))
      .toBe('Localized: Broker temporarily unavailable');
    expect(getLoginFailureMessage(
      new Error('Demo registration rejected by FXTrust-TCP-Live.'), tr,
      { routingHandles: ['FXTrust-TCP-Live'], brokerName: 'Public Desk' },
    )).toBe('Demo registration rejected by Public Desk.');
  });

  it.each([
    ['Account on acme.io is suspended', 'Acme', 'Account on Broker is suspended'],
    ['Account on markets.acme is suspended', 'Acme', 'Account on Broker is suspended'],
    ['Account on acme:8080 is suspended', 'Acme', 'Account on Broker is suspended'],
    ['Account on acme/demo is suspended', 'Acme', 'Account on Broker is suspended'],
    ['Account on acme markets ltd is suspended', 'Acme Markets', 'Account on Acme Markets is suspended'],
    ['Account on nexa-routing is suspended', 'Nexa', 'Account on Nexa is suspended'],
    ['acme is down; Acme Markets and ACME MARKETS ok, acme', 'Acme Markets', 'Acme Markets is down; Acme Markets and ACME MARKETS ok, Acme Markets'],
    ['ACME Markets is suspended', 'Acme Markets', 'ACME Markets is suspended'],
  ])('screens whole routing ids with no leftover fragment: %s', (text, name, expected) => {
    rememberBrokerRoutingHandles('acme', 'acme.io', 'markets.acme', 'acme:8080', 'acme/demo', 'acme markets ltd', 'nexa-routing');
    expect(getLoginFailureMessage(new Error(text), key => key, {
      routingHandles: ['acme', 'acme.io', 'markets.acme', 'acme:8080', 'acme/demo', 'acme markets ltd', 'nexa-routing'],
      brokerName: name,
    })).toBe(expected);
  });
});
