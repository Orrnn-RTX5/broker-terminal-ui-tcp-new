/**
 * Economic calendar client for the live broker calendar service (`GET /api/v1/calendar`).
 *
 * Mirrors `newsService.ts`: every request goes through the terminal's shared
 * REST client (`apiClient.get` with `skipAuth: true` against the broker API root),
 * so it reaches the active broker over its Binary TCP / HTTPS transport in both
 * authenticated and public/guest contexts. Never fabricates fallback events or
 * queries hardcoded third-party URLs.
 */
import { ApiError, apiClient } from '../api/client';
import { API_V2_BASE_URL } from '../config/api';
import { formatNewsText } from './newsService';

export const CALENDAR_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
export const CALENDAR_REQUEST_TIMEOUT_MS = 8_000;
export const CALENDAR_MAX_ITEMS = 500;
export const CALENDAR_MAX_WINDOW_MS = 366 * 24 * 60 * 60 * 1000;

const MAX_TITLE_LENGTH = 300;
const MAX_SHORT_FIELD_LENGTH = 80;
const MAX_VALUE_FIELD_LENGTH = 64;

export type CalendarImpact = 'high' | 'medium' | 'low' | 'holiday' | 'none';
export type CalendarPriority = 'High' | 'Medium' | 'Low' | 'Holiday';
export type CalendarSurpriseDirection = 'higher' | 'lower' | 'equal' | null;

export interface CalendarEvent {
  id: string;
  numericId: number | null;
  title: string;
  country: string;
  currency: string;
  impact: CalendarImpact;
  priority: CalendarPriority;
  forecast: string;
  previous: string;
  actual: string;
  /** UTC Unix milliseconds. */
  eventTime: number;
  period: string;
  source: string;
  allDay: boolean;
  actualNum: number | null;
  forecastNum: number | null;
  previousNum: number | null;
  surpriseDirection: CalendarSurpriseDirection;
}

export interface CalendarQuery {
  /** UTC Unix milliseconds. */
  from?: number;
  /** UTC Unix milliseconds. */
  to?: number;
  currency?: string;
  country?: string;
  impact?: string;
  signal?: AbortSignal;
}

export interface CalendarEventHistoryQuery {
  limit?: number;
  signal?: AbortSignal;
}

/** `unavailable` = the broker has no calendar service (404/502/503); `failed` = anything else. */
export type CalendarErrorKind = 'unavailable' | 'failed';

export class CalendarServiceError extends Error {
  constructor(public readonly kind: CalendarErrorKind, public readonly status?: number) {
    super(kind === 'unavailable' ? 'Economic calendar is not available' : 'Economic calendar request failed');
    this.name = 'CalendarServiceError';
  }
}

const UNAVAILABLE_STATUSES = new Set([404, 502, 503]);

export const mapCalendarError = (error: unknown): CalendarServiceError => {
  if (error instanceof CalendarServiceError) return error;
  if (error instanceof ApiError) {
    return new CalendarServiceError(UNAVAILABLE_STATUSES.has(error.status) ? 'unavailable' : 'failed', error.status);
  }
  return new CalendarServiceError('failed');
};

const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const toText = (value: unknown, maxLength: number): string => (
  typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
);

const normalizeImpact = (value: unknown): CalendarImpact => {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (raw === 'high') return 'high';
  if (raw === 'medium' || raw === 'moderate') return 'medium';
  if (raw === 'low') return 'low';
  if (raw === 'holiday') return 'holiday';
  return 'none';
};

export const impactToPriority = (impact: CalendarImpact): CalendarPriority => {
  switch (impact) {
    case 'high':
      return 'High';
    case 'medium':
      return 'Medium';
    case 'holiday':
      return 'Holiday';
    case 'low':
    case 'none':
    default:
      return 'Low';
  }
};

const normalizeSurpriseDirection = (value: unknown): CalendarSurpriseDirection => {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (raw === 'higher' || raw === 'lower' || raw === 'equal') return raw;
  return null;
};

const normalizeEventTimeMs = (value: unknown): number | null => {
  const numeric = toFiniteNumber(value);
  if (numeric !== null && numeric > 0) {
    // Backend sends UTC Unix milliseconds; defensively scale seconds if ever returned.
    return numeric < 100_000_000_000 ? Math.trunc(numeric * 1000) : Math.trunc(numeric);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
};

const extractCalendarItems = (payload: unknown): unknown[] | null => {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const items = (payload as { items?: unknown }).items;
    if (Array.isArray(items)) return items;
  }
  return null;
};

/**
 * Defensive normalization of the `/api/v1/calendar` payload.
 * Empty `{ count: 0, items: [] }` is a valid response and returns `[]`.
 * Rows missing a title or valid event_time are dropped; duplicates are deduped
 * by id; events are sorted chronologically ascending.
 */
export const normalizeCalendarResponse = (payload: unknown): CalendarEvent[] => {
  const rawItems = extractCalendarItems(payload);
  if (rawItems === null) return [];

  const seen = new Set<string>();
  const events: CalendarEvent[] = [];

  for (const raw of rawItems) {
    if (events.length >= CALENDAR_MAX_ITEMS) break;
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;

    const title = formatNewsText(toText(record.title, MAX_TITLE_LENGTH), { singleLine: true });
    const eventTime = normalizeEventTimeMs(record.event_time ?? record.eventTime);
    if (!title || eventTime === null) continue;

    const currency = toText(record.currency, MAX_SHORT_FIELD_LENGTH).toUpperCase();
    const country = toText(record.country, MAX_SHORT_FIELD_LENGTH);
    const numericId = toFiniteNumber(record.id);
    const id = numericId !== null
      ? String(Math.trunc(numericId))
      : (toText(record.id, MAX_SHORT_FIELD_LENGTH) || `${eventTime}:${currency}:${title}`);

    if (seen.has(id)) continue;
    seen.add(id);

    const impact = normalizeImpact(record.impact);
    events.push({
      id,
      numericId: numericId !== null ? Math.trunc(numericId) : null,
      title,
      country,
      currency,
      impact,
      priority: impactToPriority(impact),
      forecast: toText(record.forecast, MAX_VALUE_FIELD_LENGTH),
      previous: toText(record.previous, MAX_VALUE_FIELD_LENGTH),
      actual: toText(record.actual, MAX_VALUE_FIELD_LENGTH),
      eventTime,
      period: toText(record.period, MAX_SHORT_FIELD_LENGTH),
      source: toText(record.source, MAX_SHORT_FIELD_LENGTH),
      allDay: Boolean(record.all_day ?? record.allDay),
      actualNum: toFiniteNumber(record.actual_num ?? record.actualNum),
      forecastNum: toFiniteNumber(record.forecast_num ?? record.forecastNum),
      previousNum: toFiniteNumber(record.previous_num ?? record.previousNum),
      surpriseDirection: normalizeSurpriseDirection(record.surprise_direction ?? record.surpriseDirection),
    });
  }

  events.sort((a, b) => (a.eventTime - b.eventTime) || a.id.localeCompare(b.id));
  return events;
};

const getApiRootBaseUrl = (): string => API_V2_BASE_URL.replace(/\/api\/v2\/?$/, '');

async function requestCalendarEndpoint(
  path: string,
  options: { params?: Record<string, string | number>; signal?: AbortSignal } = {},
): Promise<CalendarEvent[]> {
  const apiRootBaseUrl = getApiRootBaseUrl();
  try {
    const payload = await apiClient.get<unknown>(path, {
      ...(apiRootBaseUrl ? { baseUrl: apiRootBaseUrl, skipDynamicUrl: true } : {}),
      skipAuth: true,
      timeoutMs: CALENDAR_REQUEST_TIMEOUT_MS,
      signal: options.signal,
      ...(options.params && Object.keys(options.params).length > 0 ? { params: options.params } : {}),
      headers: { accept: 'application/json' },
    });
    if (extractCalendarItems(payload) === null) {
      throw new CalendarServiceError('failed');
    }
    return normalizeCalendarResponse(payload);
  } catch (error) {
    throw mapCalendarError(error);
  }
}

export async function fetchCalendarEvents(query: CalendarQuery = {}): Promise<CalendarEvent[]> {
  const params: Record<string, string | number> = {};
  if (typeof query.from === 'number' && Number.isFinite(query.from) && query.from > 0) {
    params.from = Math.trunc(query.from);
  }
  if (typeof query.to === 'number' && Number.isFinite(query.to) && query.to > 0) {
    const maxTo = typeof params.from === 'number' ? params.from + CALENDAR_MAX_WINDOW_MS : undefined;
    const clampedTo = maxTo !== undefined ? Math.min(Math.trunc(query.to), maxTo) : Math.trunc(query.to);
    params.to = clampedTo;
  }
  if (query.currency && query.currency.trim() !== '') {
    params.currency = query.currency.trim().toUpperCase();
  }
  if (query.country && query.country.trim() !== '') {
    params.country = query.country.trim();
  }
  if (query.impact && query.impact.trim() !== '') {
    params.impact = query.impact.trim().toUpperCase();
  }

  return requestCalendarEndpoint('/api/v1/calendar', { params, signal: query.signal });
}

export async function fetchCalendarToday(signal?: AbortSignal): Promise<CalendarEvent[]> {
  return requestCalendarEndpoint('/api/v1/calendar/today', { signal });
}

export async function fetchCalendarWeek(signal?: AbortSignal): Promise<CalendarEvent[]> {
  return requestCalendarEndpoint('/api/v1/calendar/week', { signal });
}

export async function fetchCalendarEventHistory(
  eventId: number | string,
  options: CalendarEventHistoryQuery = {},
): Promise<CalendarEvent[]> {
  const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? 20)), 100);
  return requestCalendarEndpoint(`/api/v1/calendar/${encodeURIComponent(String(eventId))}/history`, {
    params: { limit },
    signal: options.signal,
  });
}
