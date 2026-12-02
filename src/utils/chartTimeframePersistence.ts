import type { Timeframe } from '../types/chart';
import { CANDLE_TIMEFRAMES } from './timeframeBoundary';

export const TIMEFRAME_STORAGE_KEY = 'rtx5_timeframe';

const CANONICAL_TIMEFRAMES: ReadonlySet<string> = new Set<Timeframe>(CANDLE_TIMEFRAMES);

const TIMEFRAME_ALIASES: Readonly<Record<string, Timeframe>> = {
  '1M': 'M1',
  '2M': 'M2',
  '3M': 'M3',
  '4M': 'M4',
  '5M': 'M5',
  '6M': 'M6',
  '10M': 'M10',
  '12M': 'M12',
  '15M': 'M15',
  '20M': 'M20',
  '30M': 'M30',
  '1H': 'H1',
  '2H': 'H2',
  '3H': 'H3',
  '4H': 'H4',
  '6H': 'H6',
  '8H': 'H8',
  '12H': 'H12',
  '1D': 'D1',
  '1W': 'W1',
  '1MN': 'MN',
  'MN1': 'MN',
};

export const normalizePersistedTimeframe = (value: unknown): Timeframe | null => {
  if (typeof value !== 'string') return null;
  const candidate = value.trim().toUpperCase();
  if (!candidate) return null;
  if (CANONICAL_TIMEFRAMES.has(candidate)) return candidate as Timeframe;
  return TIMEFRAME_ALIASES[candidate] ?? null;
};

export const readPersistedTimeframe = (): Timeframe | null => {
  try {
    if (typeof localStorage === 'undefined') return null;
    return normalizePersistedTimeframe(localStorage.getItem(TIMEFRAME_STORAGE_KEY));
  } catch {
    return null;
  }
};

export const writePersistedTimeframe = (value: unknown): Timeframe | null => {
  const normalized = normalizePersistedTimeframe(value);
  if (!normalized) return null;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TIMEFRAME_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage write errors
  }
  return normalized;
};
