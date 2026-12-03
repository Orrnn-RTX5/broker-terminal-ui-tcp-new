import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';

const { getMock, postMock, deleteMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  deleteMock: vi.fn(),
}));

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      get: getMock,
      post: postMock,
      delete: deleteMock,
    },
  };
});

import {
  AlertsServiceError,
  DEFAULT_ALERT_MT5_METADATA,
  createPriceAlert,
  deletePriceAlert,
  fetchPriceAlerts,
  normalizeAlertMt5Metadata,
  normalizeServerPriceAlertList,
  replacePriceAlert,
} from './alertsService';
import {
  ALERT_SOUND_URIS,
  createLocalTimeAlert,
  deleteLocalTimeAlert,
  evaluateServerPriceAlerts,
  getAlertMt5Metadata,
  getAlertsForSymbol,
  getMergedServerAlertsList,
  recordCreatedServerAlert,
  recordReplacedServerAlert,
  replaceLocalTimeAlert,
  resetServerPriceAlertMonitorForTests,
  syncServerAlertsList,
  toggleServerAlertEnabled,
} from './serverPriceAlertMonitor';
import { useAppStore } from '../store/useAppStore';
import { useNotificationStore } from '../store/useNotificationStore';

describe('alertsService', () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
    deleteMock.mockReset();
  });

  it('normalizes GET /api/v2/alerts rows and drops malformed entries', () => {
    const alerts = normalizeServerPriceAlertList([
      {
        id: 12,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.105,
        message: 'Breakout level',
        triggered: false,
        created_at: 1763860000,
      },
      {
        id: 13,
        symbol: 'XAUUSD',
        condition: 'below',
        price: 2650,
        triggered: true,
        triggered_at: 1763860500,
        created_at: 1763860000,
      },
      { id: 0, symbol: '', condition: 'cross', price: 1 },
      { id: 14, symbol: 'GBPUSD', condition: 'invalid', price: 1.25 },
      { id: 15, symbol: 'USDJPY', condition: 'cross', price: 0 },
      null,
    ]);

    expect(alerts).toEqual([
      {
        id: 12,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.105,
        message: 'Breakout level',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860000 * 1000,
      },
      {
        id: 13,
        symbol: 'XAUUSD',
        condition: 'below',
        price: 2650,
        message: '',
        triggered: true,
        triggeredAt: 1763860500 * 1000,
        createdAt: 1763860000 * 1000,
      },
    ]);
  });

  it('fetches, creates, and deletes price alerts via /api/v2/alerts', async () => {
    getMock.mockResolvedValueOnce([
      { id: 7, symbol: 'EURUSD', condition: 'cross', price: 1.09, triggered: false, created_at: 1763860000 },
    ]);
    const list = await fetchPriceAlerts();
    expect(list).toHaveLength(1);
    expect(getMock).toHaveBeenCalledWith('/alerts', expect.objectContaining({ cache: 'no-store' }));

    postMock.mockResolvedValueOnce({ id: 8, symbol: 'BTCUSD', condition: 'above', price: 95000 });
    const created = await createPriceAlert({
      symbol: 'BTCUSD',
      condition: 'above',
      price: 95000,
      message: 'Target hit',
    });
    expect(created).toMatchObject({ id: 8, symbol: 'BTCUSD', condition: 'above', price: 95000, message: 'Target hit' });
    expect(postMock).toHaveBeenCalledWith(
      '/alerts',
      { symbol: 'BTCUSD', condition: 'above', price: 95000, message: 'Target hit' },
      expect.any(Object),
    );

    deleteMock.mockResolvedValueOnce({ id: 8, status: 'deleted' });
    const deleted = await deletePriceAlert(8);
    expect(deleted).toEqual({ id: 8, status: 'deleted' });
    expect(deleteMock).toHaveBeenCalledWith('/alerts/8', expect.any(Object));
  });

  it('maps 404/501/502/503 to unavailable and 400 to validation errors', async () => {
    getMock.mockRejectedValueOnce(new ApiError(501, 'Not Implemented'));
    await expect(fetchPriceAlerts()).rejects.toMatchObject({
      name: 'AlertsServiceError',
      kind: 'unavailable',
      status: 501,
    } satisfies Partial<AlertsServiceError>);

    postMock.mockRejectedValueOnce(new ApiError(400, 'symbol and price required'));
    await expect(createPriceAlert({ symbol: 'EURUSD', condition: 'above', price: 1.1 })).rejects.toMatchObject({
      name: 'AlertsServiceError',
      kind: 'validation',
      status: 400,
      message: 'symbol and price required',
    } satisfies Partial<AlertsServiceError>);

    postMock.mockResolvedValueOnce({ symbol: 'EURUSD', condition: 'above', price: 1.1 });
    await expect(createPriceAlert({ symbol: 'EURUSD', condition: 'above', price: 1.1 })).rejects.toMatchObject({
      name: 'AlertsServiceError',
      kind: 'failed',
      message: 'Server returned an invalid price alert payload',
    } satisfies Partial<AlertsServiceError>);
  });

  it('replaces an alert via create-then-delete so failed edits keep the original alert (BUG-0144)', async () => {
    postMock.mockResolvedValueOnce({ id: 22, symbol: 'BTCUSD', condition: 'below', price: 60100 });
    deleteMock.mockResolvedValueOnce({ id: 10, status: 'deleted' });

    const result = await replacePriceAlert(10, {
      symbol: 'BTCUSD',
      condition: 'below',
      price: 60100,
      message: 'Edited target',
    });

    expect(result.deletedId).toBe(10);
    expect(result.created).toMatchObject({ id: 22, symbol: 'BTCUSD', condition: 'below', price: 60100, message: 'Edited target' });
    expect(postMock).toHaveBeenCalledBefore(deleteMock);
  });

  it('normalizes MT5 alert metadata with safe defaults', () => {
    expect(normalizeAlertMt5Metadata(null)).toEqual(DEFAULT_ALERT_MT5_METADATA);
    expect(normalizeAlertMt5Metadata({
      source: 'ASK',
      action: 'NOTIFICATION',
      sound: 'chime',
      expiresAt: 1800000000000,
      timeoutSec: 45,
      maxIterations: 0,
      targetTimeMs: 0,
    })).toEqual({
      source: 'ask',
      action: 'notification',
      sound: 'chime',
      expiresAt: 1800000000000,
      timeoutSec: 45,
      maxIterations: null,
      targetTimeMs: null,
    });
  });

  it('evaluates Bid, Ask, and Last sources distinctly without falling back Last to Bid', () => {
    localStorage.clear();
    resetServerPriceAlertMonitorForTests();
    useNotificationStore.setState({ notifications: [] });
    const scope = 'auth:test-sources';

    syncServerAlertsList(scope, []);
    recordCreatedServerAlert(
      scope,
      {
        id: 101,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.1005,
        message: 'Ask watch',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860000000,
      },
      { ...DEFAULT_ALERT_MT5_METADATA, source: 'ask', action: 'notification' },
    );
    recordCreatedServerAlert(
      scope,
      {
        id: 102,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.1005,
        message: 'Last watch',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860001000,
      },
      { ...DEFAULT_ALERT_MT5_METADATA, source: 'last', action: 'notification' },
    );
    recordCreatedServerAlert(
      scope,
      {
        id: 103,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.1005,
        message: 'Bid watch',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860002000,
      },
      { ...DEFAULT_ALERT_MT5_METADATA, source: 'bid', action: 'notification' },
    );

    // Tick has ask >= 1.1005, bid < 1.1005, no last -> ONLY Ask triggers.
    const first = evaluateServerPriceAlerts(scope, {
      EURUSD: { bid: 1.1002, ask: 1.1006 },
    }, 1763860010000);
    expect(first.map((a) => a.id)).toEqual([101]);

    // Tick has last >= 1.1005, bid still < 1.1005 -> Last triggers, Bid still waits.
    const second = evaluateServerPriceAlerts(scope, {
      EURUSD: { bid: 1.1002, ask: 1.1004, last: 1.1007 },
    }, 1763860020000);
    expect(second.map((a) => a.id)).toEqual([102]);
  });

  it('enforces Sound vs Notification actions, Sound selection, Timeout, Max iterations, Expiration, and Time alerts', () => {
    localStorage.clear();
    resetServerPriceAlertMonitorForTests();
    useNotificationStore.setState({ notifications: [] });
    const scope = 'auth:test-mt5';

    const playedSrcs: string[] = [];
    const OriginalAudio = globalThis.Audio;
    globalThis.Audio = vi.fn(function MockAudio(src?: string) {
      if (src) playedSrcs.push(src);
      return {
        volume: 1,
        play: vi.fn(() => Promise.resolve()),
      };
    }) as unknown as typeof Audio;

    try {
      syncServerAlertsList(scope, []);

      // 1) Sound-only multi-iteration alert with 30s timeout and maxIterations=2
      recordCreatedServerAlert(
        scope,
        {
          id: 201,
          symbol: 'XAUUSD',
          condition: 'above',
          price: 2650,
          message: 'Sound multi',
          triggered: false,
          triggeredAt: null,
          createdAt: 1763860000000,
        },
        {
          source: 'bid',
          action: 'sound',
          sound: 'chime',
          expiresAt: null,
          timeoutSec: 30,
          maxIterations: 2,
          targetTimeMs: null,
        },
      );

      const t0 = 1763860100000;
      const hit1 = evaluateServerPriceAlerts(scope, { XAUUSD: { bid: 2651, ask: 2651.5 } }, t0);
      expect(hit1).toHaveLength(1);
      expect(hit1[0].iterationCount).toBe(1);
      expect(hit1[0].triggered).toBe(false);
      expect(playedSrcs).toEqual([ALERT_SOUND_URIS.chime]);
      expect(useNotificationStore.getState().notifications).toHaveLength(0);

      // Within 30s cooldown -> must NOT fire
      const blocked = evaluateServerPriceAlerts(scope, { XAUUSD: { bid: 2652, ask: 2652.5 } }, t0 + 15_000);
      expect(blocked).toHaveLength(0);

      // After 30s cooldown -> 2nd hit completes maxIterations=2
      const hit2 = evaluateServerPriceAlerts(scope, { XAUUSD: { bid: 2653, ask: 2653.5 } }, t0 + 30_000);
      expect(hit2).toHaveLength(1);
      expect(hit2[0].iterationCount).toBe(2);
      expect(hit2[0].triggered).toBe(true);
      expect(playedSrcs).toEqual([ALERT_SOUND_URIS.chime, ALERT_SOUND_URIS.chime]);

      // Re-arm resets iterationCount to 0
      toggleServerAlertEnabled(scope, 201);
      const rearmed = getMergedServerAlertsList(scope, [{
        id: 201,
        symbol: 'XAUUSD',
        condition: 'above',
        price: 2650,
        message: 'Sound multi',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860000000,
      }]);
      expect(rearmed[0].triggered).toBe(false);
      expect(rearmed[0].iterationCount).toBe(0);

      // 2) Expiring alert does not trigger once expired
      recordCreatedServerAlert(
        scope,
        {
          id: 202,
          symbol: 'BTCUSD',
          condition: 'below',
          price: 70000,
          message: 'Expired watch',
          triggered: false,
          triggeredAt: null,
          createdAt: 1763860000000,
        },
        {
          source: 'bid',
          action: 'notification',
          sound: 'alert',
          expiresAt: t0 + 5000,
          timeoutSec: 0,
          maxIterations: 1,
          targetTimeMs: null,
        },
      );
      const expiredHit = evaluateServerPriceAlerts(scope, { BTCUSD: { bid: 65000, ask: 65010 } }, t0 + 6000);
      expect(expiredHit).toHaveLength(0);
      const mergedExp = getMergedServerAlertsList(scope, [{
        id: 202,
        symbol: 'BTCUSD',
        condition: 'below',
        price: 70000,
        message: 'Expired watch',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860000000,
      }]).find((a) => a.id === 202);
      expect(mergedExp?.expired).toBe(true);

      // 3) Client-side Time alert with Notification action persists across reload
      const timeAlert = createLocalTimeAlert(scope, {
        message: 'Session open',
        targetTimeMs: t0 + 60_000,
        nowMs: t0,
        mt5Meta: {
          source: 'time',
          action: 'notification',
          sound: 'ok',
          expiresAt: null,
          timeoutSec: 0,
          maxIterations: 1,
          targetTimeMs: t0 + 60_000,
        },
      });
      expect(timeAlert).not.toBeNull();
      if (!timeAlert) throw new Error('Expected local time alert to be created');
      expect(timeAlert.id).toBeLessThan(0);
      expect(evaluateServerPriceAlerts(scope, {}, t0 + 59_000)).toHaveLength(0);
      const timeHit = evaluateServerPriceAlerts(scope, {}, t0 + 60_000);
      expect(timeHit).toHaveLength(1);
      expect(timeHit[0].id).toBe(timeAlert.id);
      expect(useNotificationStore.getState().notifications).toHaveLength(1);
      expect(playedSrcs).toHaveLength(2); // Notification-only did not play audio

      // Reload monitor from localStorage
      resetServerPriceAlertMonitorForTests();
      const reloaded = getMergedServerAlertsList(scope, []);
      expect(reloaded).toHaveLength(1);
      expect(reloaded[0]).toMatchObject({
        id: timeAlert.id,
        source: 'time',
        action: 'notification',
        triggered: true,
        iterationCount: 1,
      });
    } finally {
      globalThis.Audio = OriginalAudio;
    }
  });

  it('blocks monitor mutation entry points during read-only investor sessions', () => {
    localStorage.clear();
    resetServerPriceAlertMonitorForTests();
    const scope = 'auth:test-readonly';

    useAppStore.setState({ isAuthenticated: true, isInvestorSession: false });
    const existing = createLocalTimeAlert(scope, {
      message: 'Existing time alert',
      targetTimeMs: 1_800_000_000_000,
      nowMs: 1_763_860_000_000,
      mt5Meta: {
        ...DEFAULT_ALERT_MT5_METADATA,
        source: 'time',
        targetTimeMs: 1_800_000_000_000,
      },
    });
    expect(existing).not.toBeNull();
    if (!existing) throw new Error('Expected seed time alert');

    const storageSnapshot = {
      disabled: localStorage.getItem('rtx_disabled_server_price_alerts'),
      timeAlerts: localStorage.getItem('rtx_client_time_alerts'),
      meta: localStorage.getItem('rtx_mt5_alert_metadata'),
    };

    try {
      useAppStore.setState({ isAuthenticated: true, isInvestorSession: true });

      expect(toggleServerAlertEnabled(scope, existing.id)).toBe(false);
      expect(createLocalTimeAlert(scope, {
        message: 'Blocked create',
        targetTimeMs: 1_800_000_100_000,
        mt5Meta: { ...DEFAULT_ALERT_MT5_METADATA, source: 'time', targetTimeMs: 1_800_000_100_000 },
      })).toBeNull();
      expect(replaceLocalTimeAlert(scope, existing.id, {
        message: 'Blocked replace',
        targetTimeMs: 1_800_000_200_000,
        mt5Meta: { ...DEFAULT_ALERT_MT5_METADATA, source: 'time', targetTimeMs: 1_800_000_200_000 },
      })).toBeNull();
      deleteLocalTimeAlert(scope, existing.id);

      const current = getMergedServerAlertsList(scope, []);
      expect(current).toHaveLength(1);
      expect(current[0]).toMatchObject({ id: existing.id, message: 'Existing time alert', enabled: true });
      expect(localStorage.getItem('rtx_disabled_server_price_alerts')).toBe(storageSnapshot.disabled);
      expect(localStorage.getItem('rtx_client_time_alerts')).toBe(storageSnapshot.timeAlerts);
      expect(localStorage.getItem('rtx_mt5_alert_metadata')).toBe(storageSnapshot.meta);
    } finally {
      useAppStore.setState({ isAuthenticated: false, isInvestorSession: false });
    }
  });

  it('filters symbol alerts and preserves MT5 metadata across recordReplacedServerAlert with read-only guard', () => {
    localStorage.clear();
    resetServerPriceAlertMonitorForTests();
    const scope = 'auth:test-replace';
    useAppStore.setState({ isAuthenticated: true, isInvestorSession: false });

    try {
      syncServerAlertsList(scope, []);
      recordCreatedServerAlert(
        scope,
        {
          id: 301,
          symbol: 'EURUSD',
          condition: 'above',
          price: 1.12,
          message: 'Alert A',
          triggered: false,
          triggeredAt: null,
          createdAt: 1_763_860_000_000,
        },
        {
          ...DEFAULT_ALERT_MT5_METADATA,
          source: 'ask',
          action: 'notification',
          sound: 'ok',
          timeoutSec: 45,
          maxIterations: 5,
        },
      );
      recordCreatedServerAlert(scope, {
        id: 302,
        symbol: 'XAUUSD',
        condition: 'below',
        price: 2600,
        message: 'Alert B',
        triggered: false,
        triggeredAt: null,
        createdAt: 1_763_860_001_000,
      });

      expect(getAlertsForSymbol(scope, 'eurusd').map((a) => a.id)).toEqual([301]);

      recordReplacedServerAlert(scope, 301, {
        id: 303,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.125,
        message: 'Alert A',
        triggered: false,
        triggeredAt: null,
        createdAt: 1_763_860_002_000,
      });

      const merged = getMergedServerAlertsList(scope, [
        {
          id: 301,
          symbol: 'EURUSD',
          condition: 'above',
          price: 1.12,
          message: 'Alert A',
          triggered: false,
          triggeredAt: null,
          createdAt: 1_763_860_000_000,
        },
      ]);
      expect(merged.map((a) => a.id)).toEqual([303, 302]);
      expect(getAlertMt5Metadata(scope, 303)).toMatchObject({
        source: 'ask',
        action: 'notification',
        sound: 'ok',
        timeoutSec: 45,
        maxIterations: 5,
      });
      expect(getAlertMt5Metadata(scope, 301)).toBeUndefined();

      useAppStore.setState({ isAuthenticated: true, isInvestorSession: true });
      recordReplacedServerAlert(scope, 303, {
        id: 304,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.13,
        message: 'Blocked',
        triggered: false,
        triggeredAt: null,
        createdAt: 1_763_860_003_000,
      });
      expect(getAlertsForSymbol(scope, 'EURUSD').map((a) => a.id)).toEqual([303]);
    } finally {
      useAppStore.setState({ isAuthenticated: false, isInvestorSession: false });
    }
  });
});
