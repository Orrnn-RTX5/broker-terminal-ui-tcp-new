/**
 * Pure legacy saved-account owner backfill. Fixtures are neutral.
 */
import { describe, expect, it } from 'vitest';
import type { SavedAccount } from '../store/useAppStore';
import { backfillLegacySavedAccountOwners } from './savedAccountServerMigration';

const owner = { brokerId: 'route-a', serverUrl: 'https://broker.example.test' };
const row = (login: number, server: string, extra: Partial<SavedAccount> = {}): SavedAccount => ({ login, name: 'Trader', server, ...extra });
const isHandle = (value: string) => ['handle-a', 'handle-b'].includes(value);

describe('backfillLegacySavedAccountOwners', () => {
  it('records the owner and the routing handles on owned legacy rows only', () => {
    const rows = [row(1, 'Handle-A'), row(2, 'Other-Handle'), row(3, 'Public Desk'), row(4, 'route-a')];
    const next = backfillLegacySavedAccountOwners(rows, owner, new Set(['Handle-A', 'Public Desk', 'route-a']), ['Handle-B', 'route-a'], isHandle);

    expect(next).not.toBe(rows);
    expect(next.map(r => r.login)).toEqual([1, 2, 3, 4]);
    expect(next[0]).toEqual({ ...rows[0], legacyOwner: owner, captionRoutingIds: ['Handle-A', 'Handle-B'] });
    expect(next[1]).toBe(rows[1]);
    // A public name is owned but is not a routing handle; the owner id itself is never recorded.
    expect(next[2]).toEqual({ ...rows[2], legacyOwner: owner, captionRoutingIds: ['Handle-B'] });
    expect(next[3]).toEqual({ ...rows[3], legacyOwner: owner, captionRoutingIds: ['Handle-B'] });
    for (const [index, original] of rows.entries()) {
      expect([next[index].login, next[index].server, next[index].brokerId, next[index].serverUrl])
        .toEqual([original.login, original.server, undefined, undefined]);
    }
  });

  it('keeps existing handles and is idempotent on its own output', () => {
    const rows = [row(1, 'Handle-A', { captionRoutingIds: ['Kept-One'] })];
    const once = backfillLegacySavedAccountOwners(rows, owner, new Set(['Handle-A']), ['Handle-B'], isHandle);
    expect(once[0].captionRoutingIds).toEqual(['Kept-One', 'Handle-A', 'Handle-B']);
    expect(backfillLegacySavedAccountOwners(once, owner, new Set(['Handle-A']), ['Handle-B'], isHandle)).toBe(once);
  });

  it('returns the same array when nothing applies', () => {
    const rows = [row(1, 'Handle-A', { brokerId: 'route-a' }), row(2, 'Handle-A', { serverUrl: owner.serverUrl }), row(3, 'Unowned')];
    expect(backfillLegacySavedAccountOwners(rows, owner, new Set(['Handle-A']), [], isHandle)).toBe(rows);
    expect(backfillLegacySavedAccountOwners(rows, { brokerId: '', serverUrl: '' }, new Set(['Unowned']), [], isHandle)).toBe(rows);
    expect(backfillLegacySavedAccountOwners([], owner, new Set(), [], isHandle)).toEqual([]);
  });

  it('never stamps a neutral platform label', () => {
    const rows = [row(1, 'RTX5'), row(2, 'Broker')];
    expect(backfillLegacySavedAccountOwners(rows, owner, new Set(['RTX5', 'Broker']), [], isHandle)).toBe(rows);
  });
});
