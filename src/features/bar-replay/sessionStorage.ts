import { isSymbolSupportedForReplay, isTimeframeSupportedForReplay } from './aggregation';
import {
  REPLAY_SPEED_OPTIONS,
  type ReplaySavedSession,
  type ReplaySpeed,
  type ReplayUpdateInterval,
} from './types';

const STORAGE_KEY_PREFIX = 'rtx5-bar-replay-session-v1:';

const VALID_INTERVALS = new Set<ReplayUpdateInterval>([
  'auto', 'M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1',
]);

const VALID_SPEEDS = new Set<number>(REPLAY_SPEED_OPTIONS);

export const buildReplaySessionStorageKey = (accountScopeKey: string): string => (
  `${STORAGE_KEY_PREFIX}${encodeURIComponent(accountScopeKey || 'anonymous')}`
);

const isValidSavedSession = (candidate: unknown): candidate is ReplaySavedSession => {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
  const record = candidate as Record<string, unknown>;
  if (record.version !== 1) return false;
  if (typeof record.symbol !== 'string' || !isSymbolSupportedForReplay(record.symbol)) return false;
  if (typeof record.timeframe !== 'string' || !isTimeframeSupportedForReplay(record.timeframe)) return false;
  if (typeof record.cursorSec !== 'number' || !Number.isFinite(record.cursorSec) || record.cursorSec <= 0) return false;
  if (record.status !== 'paused' && record.status !== 'ready') return false;
  if (typeof record.speed !== 'number' || !VALID_SPEEDS.has(record.speed)) return false;
  if (typeof record.updateInterval !== 'string' || !VALID_INTERVALS.has(record.updateInterval as ReplayUpdateInterval)) return false;
  if (typeof record.autoSelectInterval !== 'boolean') return false;
  if (typeof record.savedAtMs !== 'number' || !Number.isFinite(record.savedAtMs)) return false;
  return true;
};

/**
 * Automatically persists replay session state on exit (per-user/account scope).
 * Deliberately excludes chart type/style and simulated trades.
 */
export const saveReplaySession = (
  accountScopeKey: string,
  session: Omit<ReplaySavedSession, 'version' | 'savedAtMs'>,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): boolean => {
  if (!storage) return false;
  const payload: ReplaySavedSession = {
    version: 1,
    symbol: session.symbol,
    timeframe: session.timeframe,
    cursorSec: Math.floor(session.cursorSec),
    status: session.status,
    speed: session.speed as ReplaySpeed,
    updateInterval: session.updateInterval,
    autoSelectInterval: Boolean(session.autoSelectInterval),
    savedAtMs: Date.now(),
  };
  if (!isValidSavedSession(payload)) return false;

  try {
    storage.setItem(buildReplaySessionStorageKey(accountScopeKey), JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
};

export const loadReplaySession = (
  accountScopeKey: string,
  options?: {
    isSymbolAvailable?: (symbol: string) => boolean;
    storage?: Pick<Storage, 'getItem' | 'removeItem'> | null;
  },
): ReplaySavedSession | null => {
  const storage = options?.storage !== undefined
    ? options.storage
    : typeof window !== 'undefined' ? window.localStorage : null;
  if (!storage) return null;

  const key = buildReplaySessionStorageKey(accountScopeKey);
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isValidSavedSession(parsed)) {
      storage.removeItem(key);
      return null;
    }
    if (options?.isSymbolAvailable && !options.isSymbolAvailable(parsed.symbol)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

export const clearReplaySession = (
  accountScopeKey: string,
  storage: Pick<Storage, 'removeItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): void => {
  if (!storage) return;
  try {
    storage.removeItem(buildReplaySessionStorageKey(accountScopeKey));
  } catch {
    // Ignore restricted/quota storage errors gracefully.
  }
};
