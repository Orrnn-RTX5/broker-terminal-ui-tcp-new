import { describe, expect, it, vi } from 'vitest';
import {
  buildReplaySessionStorageKey,
  clearReplaySession,
  loadReplaySession,
  saveReplaySession,
} from '../sessionStorage';

const createMemoryStorage = () => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      map.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      map.delete(key);
    }),
  };
};

describe('bar-replay sessionStorage', () => {
  it('saves and restores sessions isolated per account scope key', () => {
    const storage = createMemoryStorage();

    const savedA = saveReplaySession(
      'broker1:account-1001',
      {
        symbol: 'EURUSD',
        timeframe: 'H1',
        cursorSec: 1_700_000_060,
        status: 'paused',
        speed: 2,
        updateInterval: 'M5',
        autoSelectInterval: false,
      },
      storage,
    );
    const savedB = saveReplaySession(
      'broker1:account-2002',
      {
        symbol: 'XAUUSD',
        timeframe: 'M15',
        cursorSec: 1_700_050_000,
        status: 'ready',
        speed: 5,
        updateInterval: 'auto',
        autoSelectInterval: true,
      },
      storage,
    );

    expect(savedA).toBe(true);
    expect(savedB).toBe(true);

    const restoredA = loadReplaySession('broker1:account-1001', { storage });
    const restoredB = loadReplaySession('broker1:account-2002', { storage });

    expect(restoredA).toMatchObject({
      version: 1,
      symbol: 'EURUSD',
      timeframe: 'H1',
      cursorSec: 1_700_000_060,
      status: 'paused',
      speed: 2,
      updateInterval: 'M5',
      autoSelectInterval: false,
    });
    expect(restoredB).toMatchObject({
      version: 1,
      symbol: 'XAUUSD',
      timeframe: 'M15',
      cursorSec: 1_700_050_000,
      status: 'ready',
      speed: 5,
      updateInterval: 'auto',
      autoSelectInterval: true,
    });

    clearReplaySession('broker1:account-1001', storage);
    expect(loadReplaySession('broker1:account-1001', { storage })).toBeNull();
    expect(loadReplaySession('broker1:account-2002', { storage })).not.toBeNull();
  });

  it('recovers cleanly from corrupted JSON or invalid schemas without throwing', () => {
    const storage = createMemoryStorage();
    const key = buildReplaySessionStorageKey('acct-corrupt');

    // Malformed JSON
    storage.map.set(key, '{bad json');
    expect(loadReplaySession('acct-corrupt', { storage })).toBeNull();

    // Wrong version / invalid speed -> automatically cleared
    storage.map.set(key, JSON.stringify({
      version: 99,
      symbol: 'EURUSD',
      timeframe: 'H1',
      cursorSec: 1_700_000_000,
      status: 'paused',
      speed: 999,
      updateInterval: 'auto',
      autoSelectInterval: true,
      savedAtMs: Date.now(),
    }));
    expect(loadReplaySession('acct-corrupt', { storage })).toBeNull();
    expect(storage.removeItem).toHaveBeenCalledWith(key);
  });

  it('handles storage exceptions (QuotaExceededError / SecurityError) gracefully via try/catch', () => {
    const throwingStorage = {
      getItem: vi.fn(() => {
        throw new Error('SecurityError: storage denied');
      }),
      setItem: vi.fn(() => {
        throw new Error('QuotaExceededError');
      }),
      removeItem: vi.fn(() => {
        throw new Error('SecurityError: storage denied');
      }),
    };

    expect(
      saveReplaySession(
        'acct-1',
        {
          symbol: 'EURUSD',
          timeframe: 'H1',
          cursorSec: 1_700_000_000,
          status: 'paused',
          speed: 1,
          updateInterval: 'auto',
          autoSelectInterval: true,
        },
        throwingStorage,
      ),
    ).toBe(false);

    expect(loadReplaySession('acct-1', { storage: throwingStorage })).toBeNull();
    expect(() => clearReplaySession('acct-1', throwingStorage)).not.toThrow();
  });

  it('rejects unsupported formula/spread symbols and skips unavailable symbols on restore', () => {
    const storage = createMemoryStorage();

    // Formula symbol cannot be saved
    expect(
      saveReplaySession(
        'acct-1',
        {
          symbol: 'AAPL/MSFT',
          timeframe: 'H1',
          cursorSec: 1_700_000_000,
          status: 'paused',
          speed: 1,
          updateInterval: 'auto',
          autoSelectInterval: true,
        },
        storage,
      ),
    ).toBe(false);

    // Valid symbol saved, then skipped if broker no longer lists it
    expect(
      saveReplaySession(
        'acct-1',
        {
          symbol: 'EURUSD',
          timeframe: 'H1',
          cursorSec: 1_700_000_000,
          status: 'paused',
          speed: 1,
          updateInterval: 'auto',
          autoSelectInterval: true,
        },
        storage,
      ),
    ).toBe(true);

    expect(
      loadReplaySession('acct-1', {
        storage,
        isSymbolAvailable: (sym) => sym !== 'EURUSD',
      }),
    ).toBeNull();

    expect(
      loadReplaySession('acct-1', {
        storage,
        isSymbolAvailable: (sym) => sym === 'EURUSD',
      }),
    ).not.toBeNull();
  });

  it('never persists chart style/type or simulated trades/positions into localStorage', () => {
    const storage = createMemoryStorage();
    const extraPayload = {
      symbol: 'EURUSD',
      timeframe: 'H1' as const,
      cursorSec: 1_700_000_000,
      status: 'paused' as const,
      speed: 3 as const,
      updateInterval: 'M15' as const,
      autoSelectInterval: false,
      chartType: 'heikin_ashi',
      chartStyle: { candleUp: '#00ff00' },
      simPositions: [{ id: 'pos-1', volume: 1 }],
      simClosedTrades: [{ id: 'tr-1', realizedPnL: 250 }],
      simBalance: 10_250,
    };

    const ok = saveReplaySession('acct-strip', extraPayload, storage);
    expect(ok).toBe(true);

    const raw = storage.map.get(buildReplaySessionStorageKey('acct-strip'));
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as Record<string, unknown>;

    expect(Object.keys(parsed).sort()).toEqual([
      'autoSelectInterval',
      'cursorSec',
      'savedAtMs',
      'speed',
      'status',
      'symbol',
      'timeframe',
      'updateInterval',
      'version',
    ]);
    expect(parsed).not.toHaveProperty('chartType');
    expect(parsed).not.toHaveProperty('chartStyle');
    expect(parsed).not.toHaveProperty('simPositions');
    expect(parsed).not.toHaveProperty('simClosedTrades');
    expect(parsed).not.toHaveProperty('simBalance');
  });
});
