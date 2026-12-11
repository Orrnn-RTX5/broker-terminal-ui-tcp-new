import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';

const getMock = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, apiClient: { ...actual.apiClient, get: getMock } };
});

import {
  CALENDAR_MAX_ITEMS,
  CALENDAR_REQUEST_TIMEOUT_MS,
  CalendarServiceError,
  fetchCalendarEventHistory,
  fetchCalendarEvents,
  fetchCalendarToday,
  fetchCalendarWeek,
  mapCalendarError,
  normalizeCalendarResponse,
} from './calendarService';

const rawItem = (over: Record<string, unknown> = {}) => ({
  id: 123,
  title: 'FOMC Press Release',
  country: 'United States',
  currency: 'usd',
  impact: 'high',
  forecast: '4.50%',
  previous: '4.75%',
  actual: '',
  event_time: 1796688000000,
  period: 'Dec',
  source: 'fred',
  all_day: false,
  actual_num: null,
  forecast_num: 4.5,
  previous_num: 4.75,
  surprise_direction: null,
  ...over,
});

describe('normalizeCalendarResponse', () => {
  it('maps live broker calendar items and normalizes impact/priority/numeric fields', () => {
    const events = normalizeCalendarResponse({
      count: 2,
      from: 1796651216365,
      to: 1797342416365,
      items: [
        rawItem({
          id: 202,
          title: 'CPI &amp; Core CPI m/m',
          currency: 'eur',
          impact: 'medium',
          event_time: 1796700000000,
          actual: '0.3%',
          actual_num: 0.3,
          surprise_direction: 'higher',
        }),
        rawItem({
          id: 101,
          title: 'Bank Holiday',
          impact: 'holiday',
          all_day: true,
          event_time: 1796688000000,
        }),
      ],
    });

    expect(events).toHaveLength(2);
    // Sorted chronologically ascending
    expect(events[0]).toMatchObject({
      id: '101',
      numericId: 101,
      title: 'Bank Holiday',
      currency: 'USD',
      impact: 'holiday',
      priority: 'Holiday',
      allDay: true,
      eventTime: 1796688000000,
    });
    expect(events[1]).toMatchObject({
      id: '202',
      numericId: 202,
      title: 'CPI & Core CPI m/m',
      currency: 'EUR',
      impact: 'medium',
      priority: 'Medium',
      actual: '0.3%',
      actualNum: 0.3,
      surpriseDirection: 'higher',
    });
  });

  it('treats empty { count: 0, items: [] } as a valid empty list', () => {
    expect(normalizeCalendarResponse({ count: 0, from: 1796651216365, to: 1797342416365, items: [] })).toEqual([]);
  });

  it('drops rows missing title or valid event_time, dedupes ids, and caps max items', () => {
    const out = normalizeCalendarResponse({
      items: [
        rawItem({ id: 1, title: '   ' }),
        rawItem({ id: 2, event_time: 0 }),
        rawItem({ id: 3, event_time: null }),
        rawItem({ id: 4, title: 'Valid Event', impact: 'none' }),
        rawItem({ id: 4, title: 'Duplicate Event' }),
        null,
        'invalid',
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: '4', title: 'Valid Event', impact: 'none', priority: 'Low' });

    const many = Array.from({ length: CALENDAR_MAX_ITEMS + 50 }, (_, idx) =>
      rawItem({ id: idx + 1, event_time: 1796688000000 + idx * 1000 }),
    );
    expect(normalizeCalendarResponse({ items: many })).toHaveLength(CALENDAR_MAX_ITEMS);
  });
});

describe('fetchCalendarEvents', () => {
  beforeEach(() => getMock.mockReset());

  it('requests /api/v1/calendar with skipAuth, 8000ms timeout, accept json, and normalized query params', async () => {
    getMock.mockResolvedValue({ count: 1, from: 1796651216365, to: 1797342416365, items: [rawItem()] });
    const ctrl = new AbortController();

    const out = await fetchCalendarEvents({
      from: 1796651216365,
      to: 1797342416365,
      currency: 'usd',
      country: 'United States',
      impact: 'high',
      signal: ctrl.signal,
    });

    expect(out).toHaveLength(1);
    expect(out[0].title).toBe('FOMC Press Release');

    const [path, opts] = getMock.mock.calls[0];
    expect(path).toBe('/api/v1/calendar');
    expect(opts.skipAuth).toBe(true);
    expect(opts.timeoutMs).toBe(CALENDAR_REQUEST_TIMEOUT_MS);
    expect(opts.signal).toBe(ctrl.signal);
    expect(opts.headers).toEqual({ accept: 'application/json' });
    expect(opts.params).toEqual({
      from: 1796651216365,
      to: 1797342416365,
      currency: 'USD',
      country: 'United States',
      impact: 'HIGH',
    });
  });

  it('returns [] cleanly when broker returns HTTP 200 with { count: 0, items: [] }', async () => {
    getMock.mockResolvedValue({ count: 0, from: 1796897819130, to: 1797589019130, items: [] });
    await expect(fetchCalendarEvents()).resolves.toEqual([]);
  });

  it('throws failed CalendarServiceError on malformed non-calendar response body', async () => {
    getMock.mockResolvedValue({ error: 'unexpected html' });
    await expect(fetchCalendarEvents()).rejects.toMatchObject({ kind: 'failed' });
  });

  it.each([404, 502, 503])('maps HTTP %i to unavailable', async (status) => {
    getMock.mockRejectedValueOnce(new ApiError(status, 'not available'));
    const err = await fetchCalendarEvents().catch((e) => e);
    expect(err).toBeInstanceOf(CalendarServiceError);
    expect(err.kind).toBe('unavailable');
    expect(err.status).toBe(status);
  });

  it('maps 500 and network errors to failed', async () => {
    getMock.mockRejectedValueOnce(new ApiError(500, 'internal'));
    await expect(fetchCalendarEvents()).rejects.toMatchObject({ kind: 'failed', status: 500 });
    getMock.mockRejectedValueOnce(new Error('network error'));
    const err = await fetchCalendarEvents().catch((e) => e);
    expect(err).toBeInstanceOf(CalendarServiceError);
    expect(mapCalendarError(err).kind).toBe('failed');
  });

  it('supports /api/v1/calendar/today, /week, and /{event_id}/history helpers', async () => {
    getMock.mockResolvedValue({ count: 0, items: [] });
    await fetchCalendarToday();
    expect(getMock.mock.calls[0][0]).toBe('/api/v1/calendar/today');

    await fetchCalendarWeek();
    expect(getMock.mock.calls[1][0]).toBe('/api/v1/calendar/week');

    await fetchCalendarEventHistory(123, { limit: 20 });
    expect(getMock.mock.calls[2][0]).toBe('/api/v1/calendar/123/history');
    expect(getMock.mock.calls[2][1].params).toEqual({ limit: 20 });
  });
});
