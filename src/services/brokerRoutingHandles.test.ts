import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => localStorage.clear());

it('retains historical caption exclusions across metadata changes and reloads', async () => {
  localStorage.setItem('rtx_saved_accounts_v1', JSON.stringify([{
    brokerId: 'Journal-Owner', captionRoutingIds: ['Journal-Saved-Alias'],
  }]));
  const { BROKER_ROUTING_HANDLES_STORAGE_KEY, rememberBrokerRoutingMetadata } = await import('./brokerRoutingHandles');
  const { sanitizeBrokerDisplayName } = await import('./brokerNames');

  rememberBrokerRoutingMetadata({
    broker_id: 'JOURNAL-OWNER', feed_broker_id: 'Journal-Snake-Feed', feedBrokerId: 'Journal-Camel-Feed',
    lookup_alias: 'Journal-Old-Alias', lookupOnlyHandles: [' Journal-Host-Alias/ '],
  });
  rememberBrokerRoutingMetadata({ broker_id: 'journal-owner', lookup_alias: 'Journal-New-Alias' });

  const persisted = JSON.parse(localStorage.getItem(BROKER_ROUTING_HANDLES_STORAGE_KEY) || '[]');
  expect(persisted).toEqual([
    'journal-camel-feed', 'journal-host-alias', 'journal-new-alias', 'journal-old-alias', 'journal-owner',
    'journal-saved-alias', 'journal-snake-feed',
  ]);
  expect(sanitizeBrokerDisplayName('JOURNAL-OLD-ALIAS (server.example:4443)')).toBe('Broker');
  expect(sanitizeBrokerDisplayName('JOURNAL-OLD-ALIAS(server.example:4443)')).toBe('Broker');
  expect(sanitizeBrokerDisplayName('JOURNAL-OLD-ALIAS\u00a0(server.example:4443)')).toBe('Broker');
  expect(sanitizeBrokerDisplayName('Journal Public Markets')).toBe('Journal Public Markets');

  localStorage.removeItem('rtx_saved_accounts_v1');
  vi.resetModules();
  const reloaded = await import('./brokerNames');
  for (const handle of persisted) expect(reloaded.sanitizeBrokerDisplayName(handle.toUpperCase())).toBe('Broker');
});

it.each([
  ['web sign-in', 'AnimeshFX-Live', 'animeshfx-live', 'Broker'],
  ['authenticated caption', 'FXTrust-TCP-Live', 'fxtrust-tcp-live', 'Broker'],
  ['off-target drawer row', 'AnimeshFX-Live (TCP)', 'ANIMESHFX-LIVE', 'Broker'],
  ['Navigator with directory pending', 'historic-server', 'Historic-Server', 'Broker'],
  ['Options with differently cased owner', 'desk-feed', 'DESK-FEED', 'Broker'],
  ['Web Trader with differently cased owner', 'Desk-Live', 'DESK-LIVE', 'Broker'],
  ['Alpha menu formatter output', 'Alpha-Live', 'alpha-live', 'Broker'],
  ['restored login preview', 'ANIMESHFX-LIVE(127.0.0.1:4443)', 'AnimeshFX-Live', 'Broker'],
  ['public name', 'Alpha', 'alpha-live', 'Alpha'],
  ['public name with a qualifier', 'New Desk Markets (Live)', 'desk-live', 'New Desk Markets (Live)'],
  ['qualified placeholder as public name', 'Broker (UK)', 'desk-live', 'Broker (UK)'],
])('screens the %s caption in shared rendering functions', async (_surface, value, handle, expected) => {
  const { rememberBrokerRoutingMetadata } = await import('./brokerRoutingHandles');
  const { sanitizeBrokerDisplayName } = await import('./brokerNames');
  const { resolveLoginHeading } = await import('../components/loginTitleBrand');
  const { applyTerminalWindowTitle } = await import('./brokerChrome');
  rememberBrokerRoutingMetadata({ lookupOnlyHandles: [handle] });

  expect(sanitizeBrokerDisplayName(value)).toBe(expected);
  expect(resolveLoginHeading(value, true)).toBe(`Sign in to ${expected}`);
  expect(applyTerminalWindowTitle({ brokerId: 'fixture-id', brokerName: value }))
    .toBe(`RTX5 Terminal 64-Bit - ${expected}`);
});

it.each([
  ['Journal Owner A', [], ''],
  ['Journal Owner B', [], 'Scoped Trading Desk'],
  ['Journal Owner B', ['Scoped Trading Desk'], ''],
])('screens verified names for %s against owner-specific and explicit exclusions', async (owner, exclusions, expected) => {
  const { rememberBrokerRoutingMetadata } = await import('./brokerRoutingHandles');
  const { cleanBrokerName, cleanVerifiedBrokerName } = await import('./brokerNames');
  rememberBrokerRoutingMetadata({ broker_id: 'Journal Owner A', lookup_alias: 'Scoped Trading Desk' });
  expect(cleanBrokerName('Scoped Trading Desk')).toBe('');
  expect(cleanVerifiedBrokerName('Scoped Trading Desk', owner, ...exclusions)).toBe(expected);
});

it('restores verified owner evidence from the journal while legacy flat entries remain excluded', async () => {
  vi.resetModules();
  const { BROKER_ROUTING_HANDLES_STORAGE_KEY, rememberBrokerRoutingMetadata } = await import('./brokerRoutingHandles');
  localStorage.setItem(BROKER_ROUTING_HANDLES_STORAGE_KEY, JSON.stringify(['historic plain route']));
  rememberBrokerRoutingMetadata({ broker_id: 'Prior Directory Owner', lookup_alias: 'Scoped Reload Route' });

  expect(JSON.parse(localStorage.getItem(BROKER_ROUTING_HANDLES_STORAGE_KEY) || '[]'))
    .toEqual(['historic plain route', 'prior directory owner', 'scoped reload route']);

  vi.resetModules();
  const { cleanBrokerName, cleanVerifiedBrokerName } = await import('./brokerNames');
  expect(cleanBrokerName('Scoped Reload Route')).toBe('');
  expect(cleanVerifiedBrokerName('Scoped Reload Route', 'Other Owner')).toBe('Scoped Reload Route');
  expect(cleanVerifiedBrokerName('Scoped Reload Route', 'Prior Directory Owner')).toBe('');
  expect(cleanVerifiedBrokerName('Historic Plain Route', 'Other Owner')).toBe('');

  const journal = JSON.parse(localStorage.getItem(BROKER_ROUTING_HANDLES_STORAGE_KEY) || '[]');
  localStorage.setItem(BROKER_ROUTING_HANDLES_STORAGE_KEY, JSON.stringify([...journal, 'new host route']));
  window.dispatchEvent(new CustomEvent('rtx:broker-routing-handles', { detail: [...journal, 'new host route'] }));
  expect(cleanVerifiedBrokerName('Scoped Reload Route', 'Other Owner')).toBe('Scoped Reload Route');
  expect(cleanVerifiedBrokerName('New Host Route', 'Other Owner')).toBe('');

  localStorage.removeItem('rtx5_broker_routing_provenance_v1');
  window.dispatchEvent(new StorageEvent('storage', { key: BROKER_ROUTING_HANDLES_STORAGE_KEY }));
  expect(cleanVerifiedBrokerName('Scoped Reload Route', 'Other Owner')).toBe('Scoped Reload Route');
});

it('keeps verified alias ownership when the native host loads metadata before the UI', async () => {
  vi.resetModules();
  const hostWindow = window as Window & {
    __RTX5_BROKER_DISPLAY__?: { rememberRows(rows: unknown[]): void };
  };
  window.eval(readFileSync(resolve(process.cwd(), 'desktop-clients/clientcore/broker_display_name.js'), 'utf8'));
  try {
    hostWindow.__RTX5_BROKER_DISPLAY__?.rememberRows([{ broker_id: 'Host Owner', lookup_alias: 'Host Markets' }]);
    const { cleanBrokerName, cleanVerifiedBrokerName } = await import('./brokerNames');
    expect(cleanBrokerName('Host Markets')).toBe('');
    expect(cleanVerifiedBrokerName('Host Markets', 'Public Name Owner')).toBe('Host Markets');
    expect(cleanVerifiedBrokerName('Host Markets', 'Host Owner')).toBe('');
  } finally {
    delete hostWindow.__RTX5_BROKER_DISPLAY__;
  }
});

it('keeps the bookmark journal scoped immediately after saving and after a reload', async () => {
  vi.resetModules();
  const { cleanBrokerName, cleanVerifiedBrokerNameForEndpoint } = await import('./brokerNames');
  const { useAppStore } = await import('../store/useAppStore');
  const alias = 'Bookmark Scope Markets';
  const brokerId = 'bookmark-owner';
  const endpoint = 'https://bookmarks.example/desk';
  useAppStore.getState().addSavedAccount({
    login: 4242, name: 'Trader', brokerId, serverUrl: `${endpoint}/`, server: alias, captionRoutingIds: [alias],
  });
  expect(cleanBrokerName(alias)).toBe('');
  expect(cleanVerifiedBrokerNameForEndpoint(alias, brokerId, endpoint)).toBe('');
  expect(cleanVerifiedBrokerNameForEndpoint(alias, 'other-owner', endpoint)).toBe(alias);
  expect(cleanVerifiedBrokerNameForEndpoint(alias, brokerId, 'https://bookmarks.example/other')).toBe(alias);

  vi.resetModules();
  const reloaded = await import('./brokerNames');
  expect(reloaded.cleanVerifiedBrokerNameForEndpoint(alias, brokerId, endpoint)).toBe('');
  expect(reloaded.cleanVerifiedBrokerNameForEndpoint(alias, 'other-owner', endpoint)).toBe(alias);
  expect(reloaded.cleanVerifiedBrokerNameForEndpoint(alias, brokerId, 'https://bookmarks.example/other')).toBe(alias);
});

it('restores scope from saved bookmarks when a legacy journal flattened their aliases', async () => {
  vi.resetModules();
  const { BROKER_ROUTING_HANDLES_STORAGE_KEY, rememberBrokerRoutingMetadata } = await import('./brokerRoutingHandles');
  const { cleanVerifiedBrokerNameForEndpoint } = await import('./brokerNames');
  const brokerId = 'legacy-bookmark-owner';
  const serverUrl = 'https://legacy-bookmarks.example/desk';
  const alias = 'Legacy Bookmark Markets';
  const hostAlias = 'Legacy Host Alias';
  localStorage.setItem('rtx_saved_accounts_v1', JSON.stringify([{ brokerId, serverUrl, captionRoutingIds: [alias, hostAlias] }]));
  localStorage.setItem(BROKER_ROUTING_HANDLES_STORAGE_KEY, JSON.stringify([alias.toLowerCase(), hostAlias.toLowerCase(), 'historic plain route']));
  rememberBrokerRoutingMetadata({ lookupOnlyHandles: [hostAlias] });

  expect(cleanVerifiedBrokerNameForEndpoint(alias, brokerId, serverUrl)).toBe('');
  expect(cleanVerifiedBrokerNameForEndpoint(alias, 'other-owner', serverUrl)).toBe(alias);
  expect(cleanVerifiedBrokerNameForEndpoint(hostAlias, 'other-owner', serverUrl)).toBe('');
  expect(cleanVerifiedBrokerNameForEndpoint('Historic Plain Route', 'other-owner', serverUrl)).toBe('');
});

it('returns only the handles the journal attributes to that broker and endpoint', async () => {
  const { getOwnedBrokerRoutingHandles, rememberBrokerRoutingMetadata } = await import('./brokerRoutingHandles');
  rememberBrokerRoutingMetadata(
    { broker_id: 'owner-a', server_url: 'https://a.example.test', lookup_alias: 'Handle-A', aliases: ['Handle-A2'] },
    { broker_id: 'owner-b', server_url: 'https://b.example.test', lookup_alias: 'Handle-B' },
    { lookup_alias: 'Handle-Unowned', lookupOnlyHandles: ['Handle-Global'] },
  );

  expect(getOwnedBrokerRoutingHandles('owner-a', 'https://a.example.test/')).toEqual(['handle-a', 'handle-a2', 'owner-a']);
  expect(getOwnedBrokerRoutingHandles('owner-a', 'https://b.example.test')).toEqual([]);
  expect(getOwnedBrokerRoutingHandles('owner-b', 'https://b.example.test')).toEqual(['handle-b', 'owner-b']);
  expect(getOwnedBrokerRoutingHandles('', 'https://a.example.test')).toEqual([]);
  expect(getOwnedBrokerRoutingHandles('unknown', 'https://a.example.test')).toEqual([]);
});
