import { useEffect, useSyncExternalStore } from 'react';
import { publishOrderFeedback } from '../app/trading/orderFeedback';
import { onCommittedBrokerAccountSessionScopeChange } from './brokerSession';
import { readRegisteredSymbolPriceSpec } from './dailyChangePriceModeRegistry';
import {
  DEFAULT_ALERT_MT5_METADATA,
  fetchPriceAlerts,
  normalizeAlertMt5Metadata,
  type AlertMt5Metadata,
  type AlertSound,
  type AlertSource,
  type ServerPriceAlert,
} from './alertsService';
import { getCurrentBrokerAccountSessionScopeKey } from '../features/bottom-dock/sessionScope';
import { isReadOnlyAccountSession } from './readOnlySession';
import { useAppStore } from '../store/useAppStore';
import { useNotificationStore } from '../store/useNotificationStore';
import { formatPrice } from '../utils/symbolUtils';
import { feedbackLabel, feedbackSymbol, feedbackValue } from '../utils/uiFeedback';

interface TriggeredAlertRecord {
  triggeredAt: number;
  lastTriggeredAt: number;
  triggerPrice: number;
  iterationCount: number;
  completed: boolean;
}

interface StoredTimeAlert {
  id: number;
  symbol: string;
  message: string;
  createdAt: number;
  targetTimeMs: number;
}

interface ScopedMonitorState {
  serverAlerts: ServerPriceAlert[];
  timeAlerts: ServerPriceAlert[];
  alerts: ServerPriceAlert[];
  disabledIds: Set<number>;
  expiredIds: Set<number>;
  removedServerIds: Set<number>;
  replacedServerAlerts: Map<number, ServerPriceAlert>;
  triggeredOverrides: Map<number, TriggeredAlertRecord>;
  metadata: Map<number, AlertMt5Metadata>;
  lastPrices: Map<string, number>;
}

const DISABLED_STORAGE_KEY = 'rtx_disabled_server_price_alerts';
const TRIGGERED_STORAGE_KEY = 'rtx_triggered_server_price_alerts';
const MT5_META_STORAGE_KEY = 'rtx_mt5_alert_metadata';
const TIME_ALERTS_STORAGE_KEY = 'rtx_client_time_alerts';

const buildSineWavDataUri = (freqHz: number, durationMs: number, secondFreqHz?: number): string => {
  const sampleRate = 8000;
  const totalSamples = Math.max(1, Math.floor((sampleRate * durationMs) / 1000));
  const dataSize = totalSamples;
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      bytes[offset + i] = text.charCodeAt(i);
    }
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  const half = Math.floor(totalSamples / 2);
  for (let i = 0; i < totalSamples; i += 1) {
    const hz = secondFreqHz && i >= half ? secondFreqHz : freqHz;
    const envelope = Math.min(1, i / 120, (totalSamples - i) / 120);
    const sample = Math.sin((2 * Math.PI * hz * i) / sampleRate) * 0.65 * envelope;
    bytes[44 + i] = Math.max(0, Math.min(255, Math.round(128 + sample * 127)));
  }

  if (typeof btoa !== 'function') {
    return 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
};

export const ALERT_SOUND_URIS: Record<AlertSound, string> = {
  alert: buildSineWavDataUri(880, 180),
  chime: buildSineWavDataUri(1046, 220, 1318),
  ok: buildSineWavDataUri(660, 150),
  timeout: buildSineWavDataUri(440, 240, 330),
};

const ALERT_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  year: '2-digit',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const scopedStates = new Map<string, ScopedMonitorState>();
const listeners = new Set<() => void>();
let monitorVersion = 0;

const notifyMonitorListeners = (): void => {
  monitorVersion += 1;
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore subscriber failures.
    }
  });
};

const readStorageMap = <T,>(key: string): Record<string, T> => {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, T>
      : {};
  } catch {
    return {};
  }
};

const writeStorageScope = (key: string, scopeKey: string, value: unknown): void => {
  if (typeof window === 'undefined') return;
  try {
    const all = readStorageMap<unknown>(key);
    all[scopeKey] = value;
    window.localStorage.setItem(key, JSON.stringify(all));
  } catch {
    // Ignore storage quota / private-browsing failures.
  }
};

const toStoredTimeAlert = (raw: unknown): ServerPriceAlert | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = Number(record.id);
  const targetTimeMs = Number(record.targetTimeMs);
  const createdAt = Number(record.createdAt);
  if (!Number.isSafeInteger(id) || id >= 0 || !Number.isFinite(targetTimeMs) || targetTimeMs <= 0) {
    return null;
  }
  return {
    id,
    symbol: typeof record.symbol === 'string' ? record.symbol.trim() : '',
    condition: 'above',
    price: 0,
    message: typeof record.message === 'string' ? record.message.trim() : '',
    triggered: false,
    triggeredAt: null,
    createdAt: Number.isFinite(createdAt) && createdAt > 0 ? Math.trunc(createdAt) : 0,
    source: 'time',
    targetTimeMs: Math.trunc(targetTimeMs),
  };
};

const rebuildAlertsList = (state: ScopedMonitorState): void => {
  state.alerts = [...state.serverAlerts, ...state.timeAlerts];
};

const loadScopedState = (scopeKey: string): ScopedMonitorState => {
  const existing = scopedStates.get(scopeKey);
  if (existing) return existing;

  const rawDisabled = readStorageMap<unknown>(DISABLED_STORAGE_KEY)[scopeKey];
  const disabledIds = new Set<number>();
  if (Array.isArray(rawDisabled)) {
    for (const item of rawDisabled) {
      const id = Number(item);
      if (Number.isSafeInteger(id) && id !== 0) disabledIds.add(id);
    }
  }

  const rawTriggered = readStorageMap<Record<string, unknown>>(TRIGGERED_STORAGE_KEY)[scopeKey];
  const triggeredOverrides = new Map<number, TriggeredAlertRecord>();
  if (rawTriggered && typeof rawTriggered === 'object') {
    for (const [rawId, entry] of Object.entries(rawTriggered)) {
      const id = Number(rawId);
      const record = entry && typeof entry === 'object' ? entry as Record<string, unknown> : null;
      const triggeredAt = Number(record?.triggeredAt);
      const lastTriggeredAt = Number(record?.lastTriggeredAt);
      const triggerPrice = Number(record?.triggerPrice);
      const iterationRaw = Number(record?.iterationCount);
      if (
        Number.isSafeInteger(id)
        && id !== 0
        && Number.isFinite(triggeredAt)
        && triggeredAt > 0
      ) {
        triggeredOverrides.set(id, {
          triggeredAt,
          lastTriggeredAt: Number.isFinite(lastTriggeredAt) && lastTriggeredAt > 0 ? lastTriggeredAt : triggeredAt,
          triggerPrice: Number.isFinite(triggerPrice) ? triggerPrice : 0,
          iterationCount: Number.isFinite(iterationRaw) && iterationRaw >= 0 ? Math.trunc(iterationRaw) : 1,
          completed: typeof record?.completed === 'boolean' ? record.completed : true,
        });
      }
    }
  }

  const rawMetadata = readStorageMap<Record<string, unknown>>(MT5_META_STORAGE_KEY)[scopeKey];
  const metadata = new Map<number, AlertMt5Metadata>();
  if (rawMetadata && typeof rawMetadata === 'object') {
    for (const [rawId, entry] of Object.entries(rawMetadata)) {
      const id = Number(rawId);
      if (Number.isSafeInteger(id) && id !== 0) {
        metadata.set(id, normalizeAlertMt5Metadata(entry));
      }
    }
  }

  const rawTimeAlerts = readStorageMap<unknown>(TIME_ALERTS_STORAGE_KEY)[scopeKey];
  const timeAlerts: ServerPriceAlert[] = [];
  if (Array.isArray(rawTimeAlerts)) {
    for (const entry of rawTimeAlerts) {
      const parsed = toStoredTimeAlert(entry);
      if (parsed) {
        timeAlerts.push(parsed);
        if (!metadata.has(parsed.id)) {
          metadata.set(parsed.id, {
            ...DEFAULT_ALERT_MT5_METADATA,
            source: 'time',
            targetTimeMs: parsed.targetTimeMs ?? null,
          });
        }
      }
    }
  }

  const state: ScopedMonitorState = {
    serverAlerts: [],
    timeAlerts,
    alerts: timeAlerts.slice(),
    disabledIds,
    expiredIds: new Set<number>(),
    removedServerIds: new Set<number>(),
    replacedServerAlerts: new Map<number, ServerPriceAlert>(),
    triggeredOverrides,
    metadata,
    lastPrices: new Map<string, number>(),
  };
  scopedStates.set(scopeKey, state);
  return state;
};

const persistDisabledIds = (scopeKey: string, state: ScopedMonitorState): void => {
  writeStorageScope(DISABLED_STORAGE_KEY, scopeKey, Array.from(state.disabledIds));
};

const persistTriggeredOverrides = (scopeKey: string, state: ScopedMonitorState): void => {
  const serialized: Record<string, TriggeredAlertRecord> = {};
  state.triggeredOverrides.forEach((value, id) => {
    serialized[String(id)] = value;
  });
  writeStorageScope(TRIGGERED_STORAGE_KEY, scopeKey, serialized);
};

const persistMetadata = (scopeKey: string, state: ScopedMonitorState): void => {
  const serialized: Record<string, AlertMt5Metadata> = {};
  state.metadata.forEach((value, id) => {
    serialized[String(id)] = value;
  });
  writeStorageScope(MT5_META_STORAGE_KEY, scopeKey, serialized);
};

const persistTimeAlerts = (scopeKey: string, state: ScopedMonitorState): void => {
  const serialized: StoredTimeAlert[] = state.timeAlerts.map((alert) => ({
    id: alert.id,
    symbol: alert.symbol,
    message: alert.message,
    createdAt: alert.createdAt,
    targetTimeMs: alert.targetTimeMs ?? state.metadata.get(alert.id)?.targetTimeMs ?? 0,
  }));
  writeStorageScope(TIME_ALERTS_STORAGE_KEY, scopeKey, serialized);
};

export const playAlertBeep = (sound: AlertSound = 'alert'): void => {
  if (typeof Audio === 'undefined') return;
  try {
    const uri = ALERT_SOUND_URIS[sound] ?? ALERT_SOUND_URIS.alert;
    const audio = new Audio(uri);
    audio.volume = 0.3;
    const playResult = audio.play?.();
    if (playResult && typeof playResult.catch === 'function') {
      void playResult.catch(() => undefined);
    }
  } catch {
    // Ignore audio unavailability.
  }
};

type TickLike = { bid?: number; ask?: number; last?: number };

const findSymbolTick = (
  ticks: Record<string, TickLike | undefined> | undefined,
  symbol: string,
): TickLike | undefined => {
  if (!ticks || !symbol) return undefined;
  const upper = symbol.trim().toUpperCase();
  const direct = ticks[symbol] ?? ticks[upper];
  if (direct) return direct;
  for (const [key, value] of Object.entries(ticks)) {
    if (key.trim().toUpperCase() === upper) {
      return value;
    }
  }
  return undefined;
};

const resolveTickPriceBySource = (
  ticks: Record<string, TickLike | undefined> | undefined,
  symbol: string,
  source: Exclude<AlertSource, 'time'>,
): number | null => {
  const tick = findSymbolTick(ticks, symbol);
  if (!tick) return null;
  if (source === 'bid') {
    const bid = Number(tick.bid);
    return Number.isFinite(bid) && bid > 0 ? bid : null;
  }
  if (source === 'ask') {
    const ask = Number(tick.ask);
    return Number.isFinite(ask) && ask > 0 ? ask : null;
  }
  const last = Number(tick.last);
  return Number.isFinite(last) && last > 0 ? last : null;
};

const isConditionMet = (
  condition: ServerPriceAlert['condition'],
  targetPrice: number,
  currentPrice: number,
  prevPrice: number | undefined,
): boolean => {
  if (condition === 'above') return currentPrice >= targetPrice;
  if (condition === 'below') return currentPrice <= targetPrice;
  if (currentPrice === targetPrice) return true;
  if (prevPrice === undefined || !Number.isFinite(prevPrice)) return false;
  return (prevPrice < targetPrice && currentPrice >= targetPrice)
    || (prevPrice > targetPrice && currentPrice <= targetPrice);
};

const resolveEffectiveMetadata = (state: ScopedMonitorState, alert: ServerPriceAlert): {
  meta: AlertMt5Metadata;
  hasExplicitMeta: boolean;
} => {
  const stored = state.metadata.get(alert.id);
  if (stored) {
    return { meta: stored, hasExplicitMeta: true };
  }
  return {
    meta: {
      ...DEFAULT_ALERT_MT5_METADATA,
      action: 'notification',
      source: alert.source ?? DEFAULT_ALERT_MT5_METADATA.source,
      targetTimeMs: alert.targetTimeMs ?? null,
    },
    hasExplicitMeta: false,
  };
};

export const subscribeServerAlertMonitor = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getServerAlertMonitorSnapshot = (): number => monitorVersion;

export const getAlertMt5Metadata = (scopeKey: string, id: number): AlertMt5Metadata | undefined => (
  loadScopedState(scopeKey).metadata.get(id)
);

export const mergeServerAlertState = (scopeKey: string, alert: ServerPriceAlert): ServerPriceAlert => {
  const state = loadScopedState(scopeKey);
  const { meta } = resolveEffectiveMetadata(state, alert);
  const override = state.triggeredOverrides.get(alert.id);
  const isDisabled = state.disabledIds.has(alert.id) || alert.enabled === false;
  const triggered = alert.triggered || Boolean(override?.completed);
  const iterationCount = alert.triggered
    ? (override?.iterationCount ?? (meta.maxIterations ?? 1))
    : (override?.iterationCount ?? 0);
  const isExpired = !triggered && state.expiredIds.has(alert.id);

  return {
    ...alert,
    triggered,
    triggeredAt: alert.triggeredAt ?? (triggered ? (override?.lastTriggeredAt ?? override?.triggeredAt ?? null) : null),
    enabled: !isDisabled,
    source: meta.source,
    action: meta.action,
    sound: meta.sound,
    expiresAt: meta.expiresAt,
    timeoutSec: meta.timeoutSec,
    maxIterations: meta.maxIterations,
    iterationCount,
    lastTriggeredAt: override?.lastTriggeredAt ?? alert.triggeredAt ?? null,
    expired: isExpired,
    targetTimeMs: meta.targetTimeMs ?? alert.targetTimeMs ?? null,
  };
};

export const getMergedServerAlertsList = (
  scopeKey: string,
  baseAlerts: readonly ServerPriceAlert[],
): ServerPriceAlert[] => {
  const state = loadScopedState(scopeKey);
  const merged = new Map<number, ServerPriceAlert>();
  for (const alert of baseAlerts) {
    if (state.removedServerIds.has(alert.id)) continue;
    const effective = state.replacedServerAlerts.get(alert.id) ?? alert;
    merged.set(effective.id, mergeServerAlertState(scopeKey, effective));
  }
  for (const serverAlert of state.serverAlerts) {
    if (!merged.has(serverAlert.id)) {
      merged.set(serverAlert.id, mergeServerAlertState(scopeKey, serverAlert));
    }
  }
  for (const timeAlert of state.timeAlerts) {
    if (!merged.has(timeAlert.id)) {
      merged.set(timeAlert.id, mergeServerAlertState(scopeKey, timeAlert));
    }
  }
  return Array.from(merged.values()).sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
};

export const getAlertsForSymbol = (
  scopeKey: string,
  symbol: string,
): ServerPriceAlert[] => {
  const targetSymbol = symbol.trim().toUpperCase();
  if (!targetSymbol) return [];
  const state = loadScopedState(scopeKey);
  const result: ServerPriceAlert[] = [];
  for (const alert of state.serverAlerts) {
    if (alert.symbol.trim().toUpperCase() !== targetSymbol) continue;
    const merged = mergeServerAlertState(scopeKey, alert);
    if (merged.source === 'time' || !Number.isFinite(merged.price) || merged.price <= 0) {
      continue;
    }
    result.push(merged);
  }
  return result.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
};

export const evaluateServerPriceAlerts = (
  scopeKey: string,
  ticks: Record<string, TickLike | undefined> | undefined,
  nowMs = Date.now(),
): ServerPriceAlert[] => {
  if (!scopeKey.startsWith('auth:')) return [];
  const state = loadScopedState(scopeKey);
  if (state.alerts.length === 0) return [];

  const newlyTriggered: Array<{
    alert: ServerPriceAlert;
    meta: AlertMt5Metadata;
    hasExplicitMeta: boolean;
  }> = [];
  let expiredChanged = false;

  for (const rawAlert of state.alerts) {
    const existingOverride = state.triggeredOverrides.get(rawAlert.id);
    if (rawAlert.triggered || existingOverride?.completed) continue;
    if (state.disabledIds.has(rawAlert.id) || rawAlert.enabled === false) continue;

    const { meta, hasExplicitMeta } = resolveEffectiveMetadata(state, rawAlert);

    if (meta.expiresAt !== null && nowMs >= meta.expiresAt) {
      if (!state.expiredIds.has(rawAlert.id)) {
        state.expiredIds.add(rawAlert.id);
        expiredChanged = true;
      }
      continue;
    }

    if (state.expiredIds.delete(rawAlert.id)) {
      expiredChanged = true;
    }

    if (existingOverride && meta.timeoutSec > 0) {
      const elapsedMs = nowMs - existingOverride.lastTriggeredAt;
      if (elapsedMs < meta.timeoutSec * 1000) {
        continue;
      }
    }

    let matched = false;
    let triggerPrice = 0;

    if (meta.source === 'time') {
      const targetTime = meta.targetTimeMs ?? rawAlert.targetTimeMs ?? null;
      if (targetTime !== null && nowMs >= targetTime) {
        matched = true;
      }
    } else if (ticks) {
      const sym = rawAlert.symbol.trim().toUpperCase();
      const currentPrice = resolveTickPriceBySource(ticks, sym, meta.source);
      if (currentPrice !== null) {
        const prevPrice = state.lastPrices.get(`${sym}:${meta.source}`);
        if (isConditionMet(rawAlert.condition, rawAlert.price, currentPrice, prevPrice)) {
          matched = true;
          triggerPrice = currentPrice;
        }
      }
    }

    if (matched) {
      const nextIterationCount = (existingOverride?.iterationCount ?? 0) + 1;
      const isCompleted = meta.maxIterations !== null && nextIterationCount >= meta.maxIterations;
      const record: TriggeredAlertRecord = {
        triggeredAt: existingOverride?.triggeredAt ?? nowMs,
        lastTriggeredAt: nowMs,
        triggerPrice,
        iterationCount: nextIterationCount,
        completed: isCompleted,
      };
      state.triggeredOverrides.set(rawAlert.id, record);
      newlyTriggered.push({
        alert: {
          ...rawAlert,
          triggered: isCompleted,
          triggeredAt: isCompleted ? nowMs : null,
          enabled: true,
          source: meta.source,
          action: meta.action,
          sound: meta.sound,
          expiresAt: meta.expiresAt,
          timeoutSec: meta.timeoutSec,
          maxIterations: meta.maxIterations,
          iterationCount: nextIterationCount,
          lastTriggeredAt: nowMs,
          expired: false,
          targetTimeMs: meta.targetTimeMs,
        },
        meta,
        hasExplicitMeta,
      });
    }
  }

  if (ticks) {
    const sources: readonly Exclude<AlertSource, 'time'>[] = ['bid', 'ask', 'last'];
    for (const rawAlert of state.alerts) {
      const { meta } = resolveEffectiveMetadata(state, rawAlert);
      if (meta.source === 'time') continue;
      const sym = rawAlert.symbol.trim().toUpperCase();
      if (!sym) continue;
      for (const source of sources) {
        const currentPrice = resolveTickPriceBySource(ticks, sym, source);
        if (currentPrice !== null) {
          state.lastPrices.set(`${sym}:${source}`, currentPrice);
        }
      }
    }
  }

  if (newlyTriggered.length > 0 || expiredChanged) {
    if (newlyTriggered.length > 0) {
      persistTriggeredOverrides(scopeKey, state);
    }
    notifyMonitorListeners();
  }

  for (const { alert, meta, hasExplicitMeta } of newlyTriggered) {
    const shouldPlaySound = !hasExplicitMeta || meta.action === 'sound';
    const shouldNotify = !hasExplicitMeta || meta.action === 'notification';

    if (shouldNotify) {
      if (meta.source === 'time') {
        const targetText = meta.targetTimeMs
          ? ALERT_DATE_TIME_FORMATTER.format(new Date(meta.targetTimeMs))
          : 'Scheduled time';
        const detailText = alert.message?.trim()
          ? `Time ${targetText} — ${alert.message.trim()}`
          : `Time ${targetText}`;
        useNotificationStore.getState().addNotification({
          type: 'trading',
          severity: 'warning',
          title: 'Price Alert Triggered',
          message: detailText,
        });
        publishOrderFeedback([
          feedbackLabel('Price Alert Triggered'),
          feedbackValue(`: ${detailText}`),
        ], 'warning');
      } else {
        const digits = readRegisteredSymbolPriceSpec(alert.symbol).digits ?? 5;
        const formattedTarget = formatPrice(alert.price, digits);
        const conditionText = alert.condition === 'above' ? 'above' : alert.condition === 'below' ? 'below' : 'crossed';
        const detailText = alert.message?.trim()
          ? `${alert.symbol} ${conditionText} ${formattedTarget} — ${alert.message.trim()}`
          : `${alert.symbol} ${conditionText} ${formattedTarget}`;

        useNotificationStore.getState().addNotification({
          type: 'trading',
          severity: 'warning',
          title: 'Price Alert Triggered',
          message: detailText,
        });
        publishOrderFeedback([
          feedbackLabel('Price Alert Triggered'),
          feedbackValue(': '),
          feedbackSymbol(alert.symbol),
          feedbackValue(` ${conditionText} ${formattedTarget}`),
        ], 'warning');
      }
    }

    if (shouldPlaySound) {
      playAlertBeep(meta.sound);
    }
  }

  return newlyTriggered.map((entry) => entry.alert);
};

export const syncServerAlertsList = (scopeKey: string, alerts: ServerPriceAlert[]): void => {
  const state = loadScopedState(scopeKey);
  state.serverAlerts = alerts.slice();
  state.removedServerIds.clear();
  state.replacedServerAlerts.clear();
  rebuildAlertsList(state);
  const liveIds = new Set(alerts.map((a) => a.id));
  let prunedDisabled = false;
  let prunedTriggered = false;
  let prunedMeta = false;
  for (const id of state.disabledIds) {
    if (id > 0 && !liveIds.has(id)) {
      state.disabledIds.delete(id);
      prunedDisabled = true;
    }
  }
  for (const id of state.triggeredOverrides.keys()) {
    if (id > 0 && !liveIds.has(id)) {
      state.triggeredOverrides.delete(id);
      prunedTriggered = true;
    }
  }
  for (const id of state.metadata.keys()) {
    if (id > 0 && !liveIds.has(id)) {
      state.metadata.delete(id);
      prunedMeta = true;
    }
  }
  for (const id of state.expiredIds) {
    if (id > 0 && !liveIds.has(id)) {
      state.expiredIds.delete(id);
    }
  }
  if (prunedDisabled) persistDisabledIds(scopeKey, state);
  if (prunedTriggered) persistTriggeredOverrides(scopeKey, state);
  if (prunedMeta) persistMetadata(scopeKey, state);
  notifyMonitorListeners();
  evaluateServerPriceAlerts(scopeKey, useAppStore.getState().ticks);
};

export const recordCreatedServerAlert = (
  scopeKey: string,
  alert: ServerPriceAlert,
  mt5Meta?: AlertMt5Metadata,
): void => {
  const state = loadScopedState(scopeKey);
  state.serverAlerts = [alert, ...state.serverAlerts.filter((item) => item.id !== alert.id)];
  rebuildAlertsList(state);
  state.removedServerIds.delete(alert.id);
  state.replacedServerAlerts.delete(alert.id);
  state.disabledIds.delete(alert.id);
  state.expiredIds.delete(alert.id);
  persistDisabledIds(scopeKey, state);
  if (mt5Meta) {
    state.metadata.set(alert.id, normalizeAlertMt5Metadata(mt5Meta));
    persistMetadata(scopeKey, state);
  }
  notifyMonitorListeners();
  evaluateServerPriceAlerts(scopeKey, useAppStore.getState().ticks);
};

export const recordReplacedServerAlert = (
  scopeKey: string,
  previousId: number,
  nextAlert: ServerPriceAlert,
): void => {
  if (isReadOnlyAccountSession()) return;
  const state = loadScopedState(scopeKey);
  const previousMeta = state.metadata.get(previousId);
  const hadDisabled = state.disabledIds.delete(previousId);
  const hadTriggered = state.triggeredOverrides.delete(previousId);
  state.expiredIds.delete(previousId);
  if (previousId !== nextAlert.id) {
    state.removedServerIds.add(previousId);
    state.replacedServerAlerts.delete(previousId);
  }
  state.removedServerIds.delete(nextAlert.id);
  state.disabledIds.delete(nextAlert.id);
  state.expiredIds.delete(nextAlert.id);
  state.triggeredOverrides.delete(nextAlert.id);
  state.replacedServerAlerts.set(nextAlert.id, nextAlert);

  if (previousMeta !== undefined) {
    if (previousId !== nextAlert.id) {
      state.metadata.delete(previousId);
    }
    state.metadata.set(nextAlert.id, normalizeAlertMt5Metadata(previousMeta));
    persistMetadata(scopeKey, state);
  }
  if (hadDisabled) persistDisabledIds(scopeKey, state);
  if (hadTriggered) persistTriggeredOverrides(scopeKey, state);

  state.serverAlerts = [
    nextAlert,
    ...state.serverAlerts.filter((item) => item.id !== previousId && item.id !== nextAlert.id),
  ];
  rebuildAlertsList(state);
  notifyMonitorListeners();
  evaluateServerPriceAlerts(scopeKey, useAppStore.getState().ticks);
};

export const recordDeletedServerAlert = (scopeKey: string, id: number): void => {
  const state = loadScopedState(scopeKey);
  state.serverAlerts = state.serverAlerts.filter((item) => item.id !== id);
  state.timeAlerts = state.timeAlerts.filter((item) => item.id !== id);
  rebuildAlertsList(state);
  if (id > 0) {
    state.removedServerIds.add(id);
    state.replacedServerAlerts.delete(id);
  }
  state.expiredIds.delete(id);
  const hadDisabled = state.disabledIds.delete(id);
  const hadTriggered = state.triggeredOverrides.delete(id);
  const hadMeta = state.metadata.delete(id);
  if (hadDisabled) persistDisabledIds(scopeKey, state);
  if (hadTriggered) persistTriggeredOverrides(scopeKey, state);
  if (hadMeta) persistMetadata(scopeKey, state);
  if (id < 0) persistTimeAlerts(scopeKey, state);
  notifyMonitorListeners();
};

export interface CreateLocalTimeAlertInput {
  symbol?: string;
  message?: string;
  targetTimeMs: number;
  mt5Meta: AlertMt5Metadata;
  nowMs?: number;
}

export const createLocalTimeAlert = (
  scopeKey: string,
  input: CreateLocalTimeAlertInput,
): ServerPriceAlert | null => {
  if (isReadOnlyAccountSession()) return null;
  const state = loadScopedState(scopeKey);
  const minId = state.timeAlerts.reduce((acc, item) => Math.min(acc, item.id), 0);
  const id = minId - 1;
  const nowMs = input.nowMs ?? Date.now();
  const normalizedMeta = normalizeAlertMt5Metadata({
    ...input.mt5Meta,
    source: 'time',
    targetTimeMs: input.targetTimeMs,
  });
  const created: ServerPriceAlert = {
    id,
    symbol: input.symbol?.trim().toUpperCase() || '',
    condition: 'above',
    price: 0,
    message: input.message?.trim() || '',
    triggered: false,
    triggeredAt: null,
    createdAt: nowMs,
    source: 'time',
    targetTimeMs: normalizedMeta.targetTimeMs,
  };
  state.timeAlerts = [created, ...state.timeAlerts];
  rebuildAlertsList(state);
  state.disabledIds.delete(id);
  state.expiredIds.delete(id);
  state.metadata.set(id, normalizedMeta);
  persistTimeAlerts(scopeKey, state);
  persistMetadata(scopeKey, state);
  persistDisabledIds(scopeKey, state);
  notifyMonitorListeners();
  evaluateServerPriceAlerts(scopeKey, useAppStore.getState().ticks, nowMs);
  return mergeServerAlertState(scopeKey, created);
};

export const replaceLocalTimeAlert = (
  scopeKey: string,
  id: number,
  input: CreateLocalTimeAlertInput,
): ServerPriceAlert | null => {
  if (isReadOnlyAccountSession()) return null;
  const state = loadScopedState(scopeKey);
  const nowMs = input.nowMs ?? Date.now();
  const normalizedMeta = normalizeAlertMt5Metadata({
    ...input.mt5Meta,
    source: 'time',
    targetTimeMs: input.targetTimeMs,
  });
  const updated: ServerPriceAlert = {
    id,
    symbol: input.symbol?.trim().toUpperCase() || '',
    condition: 'above',
    price: 0,
    message: input.message?.trim() || '',
    triggered: false,
    triggeredAt: null,
    createdAt: nowMs,
    source: 'time',
    targetTimeMs: normalizedMeta.targetTimeMs,
  };
  state.timeAlerts = [updated, ...state.timeAlerts.filter((item) => item.id !== id)];
  rebuildAlertsList(state);
  state.disabledIds.delete(id);
  state.expiredIds.delete(id);
  state.triggeredOverrides.delete(id);
  state.metadata.set(id, normalizedMeta);
  persistTimeAlerts(scopeKey, state);
  persistMetadata(scopeKey, state);
  persistDisabledIds(scopeKey, state);
  persistTriggeredOverrides(scopeKey, state);
  notifyMonitorListeners();
  evaluateServerPriceAlerts(scopeKey, useAppStore.getState().ticks, nowMs);
  return mergeServerAlertState(scopeKey, updated);
};

export const deleteLocalTimeAlert = (scopeKey: string, id: number): void => {
  if (isReadOnlyAccountSession()) return;
  recordDeletedServerAlert(scopeKey, id);
};

export const toggleServerAlertEnabled = (scopeKey: string, id: number): boolean => {
  if (isReadOnlyAccountSession()) return false;
  const state = loadScopedState(scopeKey);
  const existingTrigger = state.triggeredOverrides.get(id);
  const wasCompleted = Boolean(existingTrigger?.completed);
  const wasDisabled = state.disabledIds.has(id);

  if (wasCompleted) {
    // Re-arm a completed/triggered alert cleanly: reset iteration count & triggered state.
    state.triggeredOverrides.delete(id);
    state.disabledIds.delete(id);
    state.expiredIds.delete(id);
    persistTriggeredOverrides(scopeKey, state);
    persistDisabledIds(scopeKey, state);
    notifyMonitorListeners();
    evaluateServerPriceAlerts(scopeKey, useAppStore.getState().ticks);
    return true;
  }

  const nextEnabled = wasDisabled;
  if (nextEnabled) state.disabledIds.delete(id);
  else state.disabledIds.add(id);
  persistDisabledIds(scopeKey, state);
  notifyMonitorListeners();
  if (nextEnabled) {
    evaluateServerPriceAlerts(scopeKey, useAppStore.getState().ticks);
  }
  return nextEnabled;
};

export const hasActiveTimedOrExpiringAlerts = (scopeKey: string): boolean => {
  const state = loadScopedState(scopeKey);
  return state.alerts.some((alert) => {
    const existing = state.triggeredOverrides.get(alert.id);
    if (alert.triggered || existing?.completed) return false;
    if (state.disabledIds.has(alert.id) || alert.enabled === false) return false;
    if (state.expiredIds.has(alert.id)) return false;
    const { meta } = resolveEffectiveMetadata(state, alert);
    return meta.source === 'time' || meta.expiresAt !== null;
  });
};

export const resetServerPriceAlertMonitorForTests = (): void => {
  scopedStates.clear();
  listeners.clear();
  monitorVersion = 0;
};

export const useServerPriceAlertMonitor = (): void => {
  const isAuthenticated = useAppStore((s) => s.isAuthenticated);
  const sessionScopeKey = useSyncExternalStore(
    onCommittedBrokerAccountSessionScopeChange,
    getCurrentBrokerAccountSessionScopeKey,
    getCurrentBrokerAccountSessionScopeKey,
  );
  const scopeKey = isAuthenticated ? `auth:${sessionScopeKey}` : 'anon';

  useEffect(() => {
    if (!isAuthenticated || !scopeKey.startsWith('auth:')) return undefined;

    const controller = new AbortController();
    void fetchPriceAlerts({ signal: controller.signal })
      .then((list) => {
        if (!controller.signal.aborted) {
          syncServerAlertsList(scopeKey, list);
        }
      })
      .catch(() => undefined);

    let prevTicks = useAppStore.getState().ticks;
    const unsubscribeTicks = useAppStore.subscribe((state) => {
      if (state.ticks === prevTicks) return;
      prevTicks = state.ticks;
      evaluateServerPriceAlerts(scopeKey, state.ticks);
    });

    const intervalId = window.setInterval(() => {
      if (hasActiveTimedOrExpiringAlerts(scopeKey)) {
        evaluateServerPriceAlerts(scopeKey, useAppStore.getState().ticks);
      }
    }, 1000);

    return () => {
      controller.abort();
      unsubscribeTicks();
      window.clearInterval(intervalId);
    };
  }, [isAuthenticated, scopeKey]);
};
