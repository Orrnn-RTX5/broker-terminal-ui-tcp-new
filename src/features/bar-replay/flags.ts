/**
 * Bar Replay feature flags and behavioral constants.
 *
 * When `isBarReplayEnabled()` is false, the entire Bar Replay feature stays
 * completely inactive with zero runtime overhead and zero behavioral change.
 */

/**
 * Like TradingView, simulated replay trading is allowed only while replay
 * playback is actively playing (not while paused). Kept as one named constant
 * so the product rule can be toggled in one place if needed later.
 */
export const REPLAY_ALLOW_TRADING_WHILE_PAUSED = false;

type RuntimeFlagBag = Record<string, unknown> | undefined;

interface BarReplayFlagOverrides {
  barReplay?: boolean;
  replayTrading?: boolean;
}

let testFlagOverrides: BarReplayFlagOverrides | null = null;

const parseBooleanFlag = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes' || trimmed === 'on') return true;
  if (trimmed === 'false' || trimmed === '0' || trimmed === 'no' || trimmed === 'off') return false;
  return undefined;
};

const readRuntimeFlagBags = (): RuntimeFlagBag[] => {
  if (typeof window === 'undefined') return [];
  const win = window as unknown as Record<string, unknown>;
  return [
    win.__RTX5_RUNTIME_CONFIG__,
    win.__RTX_RUNTIME_CONFIG__,
    win.RUNTIME_CONFIG,
    win.__RUNTIME_CONFIG__,
  ].filter((candidate): candidate is Record<string, unknown> => Boolean(
    candidate && typeof candidate === 'object' && !Array.isArray(candidate),
  ));
};

const readFlag = (keys: readonly string[], envKey: string, defaultValue = true): boolean => {
  for (const bag of readRuntimeFlagBags()) {
    for (const key of keys) {
      if (bag && key in bag) {
        const parsed = parseBooleanFlag(bag[key]);
        if (parsed !== undefined) return parsed;
      }
    }
  }

  const metaEnv = (import.meta as unknown as { env?: Record<string, unknown> }).env;
  if (metaEnv && envKey in metaEnv) {
    const parsed = parseBooleanFlag(metaEnv[envKey]);
    if (parsed !== undefined) return parsed;
  }

  return defaultValue;
};

export const isBarReplayEnabled = (): boolean => {
  if (testFlagOverrides?.barReplay !== undefined) {
    return testFlagOverrides.barReplay;
  }
  return readFlag(
    ['ENABLE_BAR_REPLAY', 'VITE_ENABLE_BAR_REPLAY', 'enableBarReplay'],
    'VITE_ENABLE_BAR_REPLAY',
  );
};

export const isReplayTradingEnabled = (): boolean => {
  if (!isBarReplayEnabled()) return false;
  if (testFlagOverrides?.replayTrading !== undefined) {
    return testFlagOverrides.replayTrading;
  }
  return readFlag(
    ['ENABLE_REPLAY_TRADING', 'VITE_ENABLE_REPLAY_TRADING', 'enableReplayTrading'],
    'VITE_ENABLE_REPLAY_TRADING',
  );
};

/** Test-only override helper to toggle feature flags cleanly without mutating globals. */
export const __setBarReplayFlagOverridesForTests = (overrides: BarReplayFlagOverrides | null): void => {
  testFlagOverrides = overrides;
};
