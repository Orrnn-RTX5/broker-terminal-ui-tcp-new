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
  createPriceAlert,
  deletePriceAlert,
  fetchPriceAlerts,
  normalizeServerPriceAlertList,
} from './alertsService';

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
});
