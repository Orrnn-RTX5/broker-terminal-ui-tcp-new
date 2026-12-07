import { describe, expect, it, vi } from 'vitest';
import {
  computeLakhMilestones,
  createOneCrTradeRunner,
  formatOneCrTargetLabel,
  ONE_CR_COUNT_TARGET_PRESETS,
  ONE_CR_MILESTONE_LAKHS,
  ONE_CR_TRADE_TARGET,
  TEN_LAKH_TRADE_STEP,
  type OneCrOrderRequest,
} from './oneCrTradeService';
import { isBulkOrderBurstActive } from './positionSnapshotSafety';

const waitForCondition = async (predicate: () => boolean, timeoutMs = 2000): Promise<void> => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('computeLakhMilestones (10 Lakh trades per milestone -> 100 Lakh / 1 Cr trades)', () => {
  it('uses 10,000,000 total trades and 1,000,000 (10 Lakh) trades per milestone by default', () => {
    expect(ONE_CR_TRADE_TARGET).toBe(10_000_000);
    expect(TEN_LAKH_TRADE_STEP).toBe(1_000_000);
    expect(ONE_CR_MILESTONE_LAKHS).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  it('advances 10 Lakh -> 20 Lakh -> 30 Lakh ... -> 100 Lakh strictly by trade count', () => {
    const before10L = computeLakhMilestones(999_999, TEN_LAKH_TRADE_STEP, 'running');
    expect(before10L.completedLakhs).toBe(0);
    expect(before10L.activeTargetLakh).toBe(10);
    expect(before10L.currentBatchPlaced).toBe(999_999);
    expect(before10L.milestones[0].state).toBe('active');

    const at10L = computeLakhMilestones(1_000_000, TEN_LAKH_TRADE_STEP, 'running');
    expect(at10L.completedLakhs).toBe(10);
    expect(at10L.activeTargetLakh).toBe(20);
    expect(at10L.milestones[0].state).toBe('completed');
    expect(at10L.milestones[1].state).toBe('active');

    const at30L = computeLakhMilestones(3_250_000, TEN_LAKH_TRADE_STEP, 'running');
    expect(at30L.completedLakhs).toBe(30);
    expect(at30L.activeTargetLakh).toBe(40);
    expect(at30L.currentBatchPlaced).toBe(250_000);
    expect(at30L.milestones.slice(0, 3).every((m) => m.state === 'completed')).toBe(true);
    expect(at30L.milestones[3].state).toBe('active');

    const at1Cr = computeLakhMilestones(10_000_000, TEN_LAKH_TRADE_STEP, 'completed');
    expect(at1Cr.completedLakhs).toBe(100);
    expect(at1Cr.activeTargetLakh).toBeNull();
    expect(at1Cr.milestones.every((m) => m.state === 'completed')).toBe(true);
  });
});

describe('createOneCrTradeRunner', () => {
  it('defaults to 10,000,000 (1 Cr) trades with 1,000,000 (10 Lakh) trades per milestone', () => {
    const runner = createOneCrTradeRunner();
    const snap = runner.getSnapshot();
    expect(snap.targetCount).toBe(10_000_000);
    expect(snap.milestoneStepCount).toBe(1_000_000);
    expect(snap.completedLakhs).toBe(0);
    runner.dispose();
  });

  it('progresses through all 10 milestones (10 Lakh -> ... -> 100 Lakh) as trades complete', async () => {
    const runner = createOneCrTradeRunner();
    const seenOrders: OneCrOrderRequest[] = [];

    runner.start({
      symbol: 'EURUSD',
      accountLogin: 200034,
      volume: 0.01,
      targetCount: 20,
      milestoneStepCount: 2,
      concurrency: 4,
      onSettledSync: vi.fn(),
      executeOrder: async (req) => {
        seenOrders.push(req);
      },
    });

    await waitForCondition(() => runner.getSnapshot().status === 'completed');

    const snap = runner.getSnapshot();
    expect(snap.placed).toBe(20);
    expect(snap.completedLakhs).toBe(100);
    expect(snap.milestones.every((m) => m.state === 'completed')).toBe(true);
    expect(seenOrders).toHaveLength(20);
    runner.dispose();
  });

  it('supports Pause, Resume, Stop, and auto-pause on consecutive errors', async () => {
    const runner = createOneCrTradeRunner();
    const resolvers: Array<() => void> = [];

    runner.start({
      symbol: 'XAUUSD',
      accountLogin: 200034,
      volume: 0.01,
      targetCount: 6,
      milestoneStepCount: 1,
      concurrency: 2,
      onSettledSync: vi.fn(),
      executeOrder: () => new Promise<void>((resolve) => resolvers.push(resolve)),
    });

    await waitForCondition(() => resolvers.length === 2);
    runner.pause();
    expect(runner.getSnapshot().status).toBe('paused');

    resolvers.splice(0).forEach((r) => r());
    await waitForCondition(() => runner.getSnapshot().inFlight === 0 && runner.getSnapshot().placed === 2);

    runner.resume();
    const timer = setInterval(() => resolvers.splice(0).forEach((r) => r()), 5);
    try {
      await waitForCondition(() => runner.getSnapshot().status === 'completed');
    } finally {
      clearInterval(timer);
    }
    expect(runner.getSnapshot().placed).toBe(6);

    // Auto-pause on errors
    runner.start({
      symbol: 'XAUUSD',
      accountLogin: 200034,
      volume: 0.01,
      targetCount: 100,
      concurrency: 1,
      maxConsecutiveErrors: 3,
      onSettledSync: vi.fn(),
      executeOrder: async () => {
        throw new Error('Market closed');
      },
    });

    await waitForCondition(() => runner.getSnapshot().status === 'paused');
    expect(runner.getSnapshot().failed).toBe(3);
    expect(runner.getSnapshot().pauseReason).toContain('Auto-paused after 3 consecutive errors');
    expect(isBulkOrderBurstActive()).toBe(false);
    runner.dispose();
  });

  it('exposes Lakh counting target presets (1L, 5L, 10L..100L) and tracks bulk burst lock symmetrically', async () => {
    expect(ONE_CR_COUNT_TARGET_PRESETS.map((p) => p.trades)).toEqual([
      100_000,
      500_000,
      1_000_000,
      2_000_000,
      3_000_000,
      4_000_000,
      5_000_000,
      6_000_000,
      7_000_000,
      8_000_000,
      9_000_000,
      10_000_000,
    ]);
    expect(formatOneCrTargetLabel(100_000)).toBe('1 Lakh');
    expect(formatOneCrTargetLabel(500_000)).toBe('5 Lakh');
    expect(formatOneCrTargetLabel(10_000_000)).toBe('100 Lakh (1 Cr)');

    const runner = createOneCrTradeRunner();
    let release!: () => void;
    expect(isBulkOrderBurstActive()).toBe(false);
    runner.start({
      symbol: 'XAUUSD',
      accountLogin: 200034,
      volume: 0.01,
      targetCount: 1,
      concurrency: 1,
      onSettledSync: vi.fn(),
      executeOrder: () => new Promise<void>((resolve) => { release = resolve; }),
    });
    expect(isBulkOrderBurstActive()).toBe(true);
    runner.pause();
    expect(isBulkOrderBurstActive()).toBe(false);
    runner.resume();
    expect(isBulkOrderBurstActive()).toBe(true);
    release();
    await waitForCondition(() => runner.getSnapshot().status === 'completed');
    expect(isBulkOrderBurstActive()).toBe(false);
    runner.dispose();
  });
});
