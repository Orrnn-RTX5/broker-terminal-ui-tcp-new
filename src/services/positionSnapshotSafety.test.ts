// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isBulkOrderBurstActive,
  markBulkOrderBurstSettled,
  markBulkOrderBurstStarted,
  requestPositionSnapshotRevalidation,
  shouldDeferEmptyPositionSnapshot,
} from './positionSnapshotSafety';

afterEach(() => {
  while (isBulkOrderBurstActive()) markBulkOrderBurstSettled();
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

describe('bulk order burst revalidation throttling', () => {
  it('defers snapshot revalidation storms while a bulk burst is active and flushes once settled', () => {
    vi.useFakeTimers();
    const toolboxSpy = vi.fn();
    const forceSpy = vi.fn();
    window.addEventListener('rtx:toolbox-trade-refresh', toolboxSpy);
    window.addEventListener('rtx:force-refresh-positions', forceSpy);
    try {
      markBulkOrderBurstStarted();
      expect(isBulkOrderBurstActive()).toBe(true);
      expect(requestPositionSnapshotRevalidation()).toBe(false);
      expect(requestPositionSnapshotRevalidation({ quietWindowMs: 500 })).toBe(false);
      vi.advanceTimersByTime(5_000);
      expect(toolboxSpy).not.toHaveBeenCalled();
      expect(forceSpy).not.toHaveBeenCalled();

      markBulkOrderBurstSettled();
      expect(isBulkOrderBurstActive()).toBe(false);
      vi.advanceTimersByTime(2_000);
      expect(toolboxSpy).toHaveBeenCalledTimes(1);
      expect(forceSpy).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('rtx:toolbox-trade-refresh', toolboxSpy);
      window.removeEventListener('rtx:force-refresh-positions', forceSpy);
    }
  });
});
