import { ApiError, apiClient, type ApiRequestOptions } from '../api/client';
import { API_V2_BASE_URL } from '../config/api';

export type ServerAlertCondition = 'above' | 'below' | 'cross';
export type AlertSource = 'bid' | 'ask' | 'last' | 'time';
export type AlertAction = 'sound' | 'notification';
export type AlertSound = 'alert' | 'chime' | 'ok' | 'timeout';

export interface AlertMt5Metadata {
  source: AlertSource;
  action: AlertAction;
  sound: AlertSound;
  expiresAt: number | null;
  timeoutSec: number;
  maxIterations: number | null;
  targetTimeMs: number | null;
}

export const DEFAULT_ALERT_MT5_METADATA: AlertMt5Metadata = {
  source: 'bid',
  action: 'sound',
  sound: 'alert',
  expiresAt: null,
  timeoutSec: 10,
  maxIterations: 1,
  targetTimeMs: null,
};

export interface ServerPriceAlert {
  id: number;
  symbol: string;
  condition: ServerAlertCondition;
  price: number;
  message: string;
  triggered: boolean;
  triggeredAt: number | null;
  createdAt: number;
  enabled?: boolean;
  source?: AlertSource;
  action?: AlertAction;
  sound?: AlertSound;
  expiresAt?: number | null;
  timeoutSec?: number;
  maxIterations?: number | null;
  iterationCount?: number;
  lastTriggeredAt?: number | null;
  expired?: boolean;
  targetTimeMs?: number | null;
}

export interface CreateServerPriceAlertInput {
  symbol: string;
  condition: ServerAlertCondition;
  price: number;
  message?: string;
}

export type AlertsErrorKind = 'unavailable' | 'validation' | 'failed';

export class AlertsServiceError extends Error {
  constructor(
    public readonly kind: AlertsErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'AlertsServiceError';
  }
}

const VALID_CONDITIONS = new Set<ServerAlertCondition>(['above', 'below', 'cross']);
const VALID_SOURCES = new Set<AlertSource>(['bid', 'ask', 'last', 'time']);
const VALID_ACTIONS = new Set<AlertAction>(['sound', 'notification']);
const VALID_SOUNDS = new Set<AlertSound>(['alert', 'chime', 'ok', 'timeout']);
const UNAVAILABLE_STATUSES = new Set([404, 501, 502, 503]);

export const normalizeAlertMt5Metadata = (raw: unknown): AlertMt5Metadata => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_ALERT_MT5_METADATA };
  }
  const record = raw as Record<string, unknown>;
  const rawSource = String(record.source ?? '').trim().toLowerCase();
  const source: AlertSource = VALID_SOURCES.has(rawSource as AlertSource)
    ? (rawSource as AlertSource)
    : DEFAULT_ALERT_MT5_METADATA.source;
  const rawAction = String(record.action ?? '').trim().toLowerCase();
  const action: AlertAction = VALID_ACTIONS.has(rawAction as AlertAction)
    ? (rawAction as AlertAction)
    : DEFAULT_ALERT_MT5_METADATA.action;
  const rawSound = String(record.sound ?? '').trim().toLowerCase();
  const sound: AlertSound = VALID_SOUNDS.has(rawSound as AlertSound)
    ? (rawSound as AlertSound)
    : DEFAULT_ALERT_MT5_METADATA.sound;
  const expiresRaw = toFiniteNumber(record.expiresAt);
  const expiresAt = expiresRaw !== null && expiresRaw > 0 ? Math.trunc(expiresRaw) : null;
  const timeoutRaw = toFiniteNumber(record.timeoutSec);
  const timeoutSec = timeoutRaw !== null && timeoutRaw >= 0 ? Math.trunc(timeoutRaw) : DEFAULT_ALERT_MT5_METADATA.timeoutSec;
  const maxIterRaw = record.maxIterations === null ? null : toFiniteNumber(record.maxIterations);
  const maxIterations = maxIterRaw === null
    ? null
    : maxIterRaw >= 1
      ? Math.trunc(maxIterRaw)
      : maxIterRaw === 0
        ? null
        : DEFAULT_ALERT_MT5_METADATA.maxIterations;
  const targetTimeRaw = toFiniteNumber(record.targetTimeMs);
  const targetTimeMs = targetTimeRaw !== null && targetTimeRaw > 0 ? Math.trunc(targetTimeRaw) : null;

  return {
    source,
    action,
    sound,
    expiresAt,
    timeoutSec,
    maxIterations,
    targetTimeMs,
  };
};

const alertsV2Options = (options?: ApiRequestOptions): ApiRequestOptions => ({
  ...options,
  baseUrl: options?.baseUrl || API_V2_BASE_URL,
});

const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/** Converts unix seconds or unix milliseconds into unix milliseconds. */
const toUnixMs = (value: unknown): number | null => {
  const num = toFiniteNumber(value);
  if (num === null || num <= 0) return null;
  return num < 100_000_000_000 ? Math.trunc(num * 1000) : Math.trunc(num);
};

export const normalizeServerAlertCondition = (value: unknown): ServerAlertCondition | null => {
  const normalized = String(value ?? '').trim().toLowerCase();
  return VALID_CONDITIONS.has(normalized as ServerAlertCondition)
    ? (normalized as ServerAlertCondition)
    : null;
};

export const normalizeServerPriceAlert = (raw: unknown): ServerPriceAlert | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = toFiniteNumber(record.id);
  const symbol = typeof record.symbol === 'string' ? record.symbol.trim() : '';
  const condition = normalizeServerAlertCondition(record.condition);
  const price = toFiniteNumber(record.price);

  if (id === null || !symbol || !condition || price === null || price <= 0) {
    return null;
  }

  return {
    id: Math.trunc(id),
    symbol,
    condition,
    price,
    message: typeof record.message === 'string' ? record.message.trim() : '',
    triggered: record.triggered === true,
    triggeredAt: toUnixMs(record.triggered_at ?? record.triggeredAt),
    createdAt: toUnixMs(record.created_at ?? record.createdAt) ?? 0,
  };
};

export const normalizeServerPriceAlertList = (payload: unknown): ServerPriceAlert[] => {
  const rows = Array.isArray(payload)
    ? payload
    : (payload && typeof payload === 'object'
        && Array.isArray((payload as { data?: unknown; alerts?: unknown }).data ?? (payload as { alerts?: unknown }).alerts))
      ? ((payload as { data?: unknown[]; alerts?: unknown[] }).data ?? (payload as { alerts?: unknown[] }).alerts ?? [])
      : [];

  return rows
    .map(normalizeServerPriceAlert)
    .filter((item): item is ServerPriceAlert => item !== null);
};

export const mapAlertsServiceError = (error: unknown): AlertsServiceError => {
  if (error instanceof AlertsServiceError) return error;
  if (error instanceof ApiError) {
    if (UNAVAILABLE_STATUSES.has(error.status)) {
      return new AlertsServiceError('unavailable', 'Price alerts service is unavailable on this server', error.status);
    }
    if (error.status === 400 || error.status === 422) {
      return new AlertsServiceError('validation', error.message || 'Invalid price alert parameters', error.status);
    }
    return new AlertsServiceError('failed', error.message || 'Price alerts request failed', error.status);
  }
  return new AlertsServiceError('failed', error instanceof Error ? error.message : 'Price alerts request failed');
};

export async function fetchPriceAlerts(options?: { signal?: AbortSignal }): Promise<ServerPriceAlert[]> {
  try {
    const payload = await apiClient.get<unknown>('/alerts', alertsV2Options({
      cache: 'no-store',
      signal: options?.signal,
    }));
    return normalizeServerPriceAlertList(payload);
  } catch (error) {
    throw mapAlertsServiceError(error);
  }
}

export async function createPriceAlert(
  input: CreateServerPriceAlertInput,
  options?: { signal?: AbortSignal },
): Promise<ServerPriceAlert> {
  const symbol = input.symbol.trim();
  const condition = normalizeServerAlertCondition(input.condition);
  const price = Number(input.price);
  const message = input.message?.trim() ?? '';

  if (!symbol || !condition || !Number.isFinite(price) || price <= 0) {
    throw new AlertsServiceError('validation', 'Symbol, valid condition, and positive target price are required', 400);
  }

  try {
    const payload = await apiClient.post<unknown>(
      '/alerts',
      {
        symbol,
        condition,
        price,
        ...(message ? { message } : {}),
      },
      alertsV2Options({ signal: options?.signal }),
    );
    const payloadRecord = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
    const unwrapped = payloadRecord && payloadRecord.data && typeof payloadRecord.data === 'object'
      ? payloadRecord.data
      : payloadRecord && payloadRecord.alert && typeof payloadRecord.alert === 'object'
        ? payloadRecord.alert
        : payloadRecord;
    const normalized = normalizeServerPriceAlert({
      triggered: false,
      created_at: Math.floor(Date.now() / 1000),
      message,
      ...(unwrapped && typeof unwrapped === 'object' ? unwrapped : {}),
    });
    if (!normalized) {
      throw new AlertsServiceError('failed', 'Server returned an invalid price alert payload');
    }
    return normalized;
  } catch (error) {
    throw mapAlertsServiceError(error);
  }
}

export async function deletePriceAlert(
  id: number | string,
  options?: { signal?: AbortSignal },
): Promise<{ id: number; status: string }> {
  const numericId = Number(id);
  if (!Number.isFinite(numericId) || numericId <= 0) {
    throw new AlertsServiceError('validation', 'Valid alert ID is required', 400);
  }

  try {
    const payload = await apiClient.delete<{ id?: unknown; status?: unknown }>(
      `/alerts/${encodeURIComponent(String(Math.trunc(numericId)))}`,
      alertsV2Options({ signal: options?.signal }),
    );
    const parsedId = toFiniteNumber(payload?.id);
    return {
      id: parsedId !== null ? Math.trunc(parsedId) : Math.trunc(numericId),
      status: typeof payload?.status === 'string' && payload.status.trim() ? payload.status : 'deleted',
    };
  } catch (error) {
    throw mapAlertsServiceError(error);
  }
}

export async function replacePriceAlert(
  oldId: number | string,
  input: CreateServerPriceAlertInput,
  options?: { signal?: AbortSignal },
): Promise<{ created: ServerPriceAlert; deletedId: number }> {
  const numericOldId = Number(oldId);
  if (!Number.isFinite(numericOldId) || numericOldId <= 0) {
    throw new AlertsServiceError('validation', 'Valid alert ID is required', 400);
  }
  const created = await createPriceAlert(input, options);
  const deleted = await deletePriceAlert(numericOldId, options);
  return { created, deletedId: deleted.id };
}
