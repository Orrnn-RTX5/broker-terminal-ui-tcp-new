import type { Time } from 'lightweight-charts';
import type { IndicatorManager, OHLCData } from '../../services/indicatorManager';
import type { Candle } from '../../types/chart';
import type { ReplaySpeed } from './types';

export const HIGH_SPEED_INDICATOR_MIN_SPEED = 5;
export const HIGH_SPEED_INDICATOR_INTERVAL_MS = 120;

const toOhlcPoint = (bar: Candle): OHLCData => ({
  time: bar.time as Time,
  open: bar.open,
  high: bar.high,
  low: bar.low,
  close: bar.close,
  volume: bar.volume,
});

/**
 * High-speed Bar Replay indicator sync scheduler.
 *
 * Eliminates per-step O(N) array cloning and throttles full indicator recalculations
 * during fast playback (`speed >= 5x`) while guaranteeing exact synchronous flushes
 * whenever playback pauses, steps manually, jumps, or ends.
 */
export class ReplayIndicatorSyncScheduler {
  private cachedOhlc: OHLCData[] = [];
  private lastFlushMs = 0;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingRaf: number | null = null;
  private hasPendingFlush = false;
  private disposed = false;

  constructor(
    private readonly indicatorManager: IndicatorManager,
    private readonly nowMs: () => number = () => Date.now(),
    private readonly minIntervalMs: number = HIGH_SPEED_INDICATOR_INTERVAL_MS,
  ) {}

  syncIncremental(
    replayCandles: readonly Candle[],
    latest: Candle,
    options: { isPlaying: boolean; speed: ReplaySpeed },
  ): void {
    if (this.disposed) return;
    if (!this.hasActiveIndicators()) {
      // Zero allocations when no indicators are attached.
      this.cachedOhlc = [];
      this.cancelScheduled();
      return;
    }

    // Maintain O(1) incremental mirror of OHLCData when cache aligns with replayCandles.
    const point = toOhlcPoint(latest);
    const cacheLen = this.cachedOhlc.length;
    if (cacheLen > 0 && Math.abs(cacheLen - replayCandles.length) <= 1) {
      const last = this.cachedOhlc[cacheLen - 1];
      if (last && last.time === point.time) {
        this.cachedOhlc[cacheLen - 1] = point;
      } else if (cacheLen + 1 === replayCandles.length) {
        this.cachedOhlc.push(point);
      } else {
        this.rebuildCache(replayCandles);
      }
    } else {
      this.rebuildCache(replayCandles);
    }

    if (!options.isPlaying || options.speed < HIGH_SPEED_INDICATOR_MIN_SPEED) {
      this.flushNow();
      return;
    }

    const elapsed = this.nowMs() - this.lastFlushMs;
    if (elapsed >= this.minIntervalMs && !this.hasPendingFlush) {
      this.flushNow();
      return;
    }

    this.hasPendingFlush = true;
    if (this.pendingTimer === null && this.pendingRaf === null) {
      const remaining = Math.max(16, this.minIntervalMs - elapsed);
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        if (this.disposed) return;
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          this.pendingRaf = window.requestAnimationFrame(() => {
            this.pendingRaf = null;
            if (!this.disposed && this.hasPendingFlush) {
              this.flushNow();
            }
          });
        } else if (this.hasPendingFlush) {
          this.flushNow();
        }
      }, remaining);
    }
  }

  syncFull(replayCandles: readonly Candle[]): void {
    if (this.disposed) return;
    this.cancelScheduled();
    if (!this.hasActiveIndicators()) {
      this.cachedOhlc = [];
      return;
    }
    this.rebuildCache(replayCandles);
    this.flushNow();
  }

  flushIfPending(): void {
    if (this.disposed || !this.hasPendingFlush) return;
    this.cancelScheduled();
    if (!this.hasActiveIndicators()) return;
    this.flushNow();
  }

  reset(): void {
    this.cancelScheduled();
    this.cachedOhlc = [];
    this.lastFlushMs = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.reset();
  }

  private hasActiveIndicators(): boolean {
    if (typeof this.indicatorManager.getIndicators !== 'function') {
      return true;
    }
    return this.indicatorManager.getIndicators().length > 0;
  }

  private rebuildCache(replayCandles: readonly Candle[]): void {
    this.cachedOhlc = new Array<OHLCData>(replayCandles.length);
    for (let i = 0; i < replayCandles.length; i += 1) {
      this.cachedOhlc[i] = toOhlcPoint(replayCandles[i]);
    }
  }

  private flushNow(): void {
    this.cancelScheduled();
    this.hasPendingFlush = false;
    this.lastFlushMs = this.nowMs();
    this.indicatorManager.setOHLCData(this.cachedOhlc);
  }

  private cancelScheduled(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.pendingRaf !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.pendingRaf);
      this.pendingRaf = null;
    }
    this.hasPendingFlush = false;
  }
}
