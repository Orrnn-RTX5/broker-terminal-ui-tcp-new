// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const cacheKey = 'rtx_account_sessions_v3';
const scope = { brokerId: 'broker-a', serverUrl: 'https://trade.example.test', login: '200001' };
const scopeKey = JSON.stringify([scope.brokerId, scope.serverUrl, scope.login]);
const credentials = {
  authToken: 'fixture-access-marker',
  refreshToken: 'fixture-refresh-marker',
  authSecret: 'fixture-secret-marker',
  password: 'fixture-password-marker',
};
const storageAreas = [localStorage, sessionStorage];

beforeEach(() => {
  vi.resetModules();
  for (const storage of storageAreas) storage.clear();
});

const expectOnlyAccountReference = () => {
  for (const storage of storageAreas) {
    expect(JSON.parse(storage.getItem(cacheKey) ?? '{}')).toEqual({
      [scopeKey]: { ...scope, updatedAt: expect.any(Number) },
    });
    for (const [field, value] of Object.entries(credentials)) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index) ?? '';
        expect(key).not.toContain(value);
        const stored = storage.getItem(key) ?? '';
        expect(stored).not.toContain(value);
        expect(stored).not.toContain(`"${field}"`);
      }
    }
  }
};

describe('account session cache Web Storage', () => {
  it('serializes only the account reference even when passed a credential-bearing object', async () => {
    const cache = await import('./accountSessionCache');
    const input = { ...scope, ...credentials };
    cache.rememberAccountSession(input);

    expectOnlyAccountReference();
    expect(cache.getCachedAccountSession(scope)).toEqual({ ...scope, updatedAt: expect.any(Number) });
  });

  it('scrubs credential fields from snapshots already in both storage areas', async () => {
    const queryUrl = `${scope.serverUrl}/?proof=${credentials.authSecret}`;
    const snapshot = {
      [scopeKey]: { ...scope, ...credentials, serverUrl: `${scope.serverUrl}/#${credentials.authSecret}`, updatedAt: 1 },
      [JSON.stringify([scope.brokerId, queryUrl, scope.login])]: { ...scope, serverUrl: queryUrl, updatedAt: 2 },
    };
    for (const storage of storageAreas) storage.setItem(cacheKey, JSON.stringify(snapshot));

    const cache = await import('./accountSessionCache');
    await cache.migrateLegacyAccountSessionPasswords();

    expectOnlyAccountReference();
    expect(cache.getCachedAccountSession(scope)).toEqual({ ...scope, updatedAt: 1 });
  });
});
