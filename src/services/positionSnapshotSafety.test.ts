// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  arePositionsReadsInFlight,
  markPositionsReadSettled,
  markPositionsReadStarted,
  requestPositionSnapshotRevalidation,
  shouldDeferEmptyPositionSnapshot,
} from './positionSnapshotSafety';

afterEach(() => {
  while (arePositionsReadsInFlight()) markPositionsReadSettled();
  vi.useRealTimers();
});

describe('shouldDeferEmptyPositionSnapshot', () => {
  it('protects a visible position list from an empty stream snapshot', () => {
    expect(shouldDeferEmptyPositionSnapshot([{ id: 347978 }], [])).toBe(true);
  });

  it('allows an empty list to remain empty and accepts non-empty snapshots', () => {
    expect(shouldDeferEmptyPositionSnapshot([], [])).toBe(false);
    expect(shouldDeferEmptyPositionSnapshot([{ id: 347978 }], [{ id: 347986 }])).toBe(false);
  });
});

describe('snapshot revalidation throttling', () => {
  it('coalesces rapid quiet-window revalidations and defers while a positions read is in flight', () => {
    vi.useFakeTimers();
    const toolboxSpy = vi.fn();
    const forceSpy = vi.fn();
    window.addEventListener('rtx:toolbox-trade-refresh', toolboxSpy);
    window.addEventListener('rtx:force-refresh-positions', forceSpy);
    try {
      markPositionsReadStarted();
      expect(arePositionsReadsInFlight()).toBe(true);
      expect(requestPositionSnapshotRevalidation({ quietWindowMs: 500 })).toBe(false);
      expect(requestPositionSnapshotRevalidation({ quietWindowMs: 500 })).toBe(false);
      vi.advanceTimersByTime(3_000);
      expect(toolboxSpy).not.toHaveBeenCalled();
      expect(forceSpy).not.toHaveBeenCalled();

      markPositionsReadSettled();
      expect(arePositionsReadsInFlight()).toBe(false);
      vi.advanceTimersByTime(2_500);
      expect(toolboxSpy).toHaveBeenCalledTimes(1);
      expect(forceSpy).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('rtx:toolbox-trade-refresh', toolboxSpy);
      window.removeEventListener('rtx:force-refresh-positions', forceSpy);
    }
  });
});
