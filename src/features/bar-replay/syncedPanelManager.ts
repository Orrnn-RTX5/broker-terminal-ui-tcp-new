import type { Candle, Timeframe } from '../../types/chart';
import {
  aggregateBaseBarsUpToCursor,
  getReplayBaseTimeframe,
} from './aggregation';
import { ReplayChunkBuffer } from './chunkBuffer';
import type { ReplayBaseTimeframe, ReplayHistoryFetcher } from './types';

export interface SyncedReplayPanelSyncInput {
  symbol: string;
  timeframe: Timeframe;
  cursorSec: number;
  boundaryOffsetSeconds: number;
  primarySymbol: string | null;
  primaryBaseTimeframe: ReplayBaseTimeframe | null;
  primaryBaseBars: readonly Candle[];
  fetcher: ReplayHistoryFetcher;
}

export interface SyncedReplayPanelResult {
  candles: Candle[];
  latestCandle: Candle | null;
  incremental: boolean;
}

const normalizeSymbol = (value: string | null | undefined): string => (
  (value ?? '').trim().toUpperCase()
);

/**
 * Synchronizes a secondary chart panel in a multi-chart layout to the primary
 * Bar Replay cursor (`cursorSec`).
 *
 * - Same-symbol, same-base-timeframe panels (e.g. H4 + M15 + M5 on EURUSD)
 *   aggregate directly from the primary controller's already-buffered base bars
 *   with zero extra network calls.
 * - Cross-symbol or cross-base-timeframe panels maintain an isolated read-only
 *   `ReplayChunkBuffer` clamped strictly to `<= cursorSec`.
 */
export class SyncedReplayPanelController {
  private buffer: ReplayChunkBuffer | null = null;
  private bufferKey: string | null = null;
  private lastSymbol: string | null = null;
  private lastTimeframe: Timeframe | null = null;
  private lastCursorSec: number | null = null;
  private lastCandles: Candle[] = [];
  private disposed = false;

  async syncToCursor(input: SyncedReplayPanelSyncInput): Promise<SyncedReplayPanelResult | null> {
    if (this.disposed) return null;

    const panelSym = normalizeSymbol(input.symbol);
    const primarySym = normalizeSymbol(input.primarySymbol);
    const panelBaseTf = getReplayBaseTimeframe(input.timeframe);
    const canReusePrimaryBuffer = (
      Boolean(panelSym)
      && panelSym === primarySym
      && input.primaryBaseTimeframe === panelBaseTf
      && input.primaryBaseBars.length > 0
    );

    const sameTarget = (
      this.lastSymbol === panelSym
      && this.lastTimeframe === input.timeframe
    );
    const isForwardStep = (
      sameTarget
      && this.lastCursorSec !== null
      && input.cursorSec > this.lastCursorSec
      && this.lastCandles.length > 0
    );

    let baseBars: readonly Candle[];

    if (canReusePrimaryBuffer) {
      this.disposeBuffer();
      baseBars = input.primaryBaseBars;
    } else {
      const nextKey = `${panelSym}|${panelBaseTf}`;
      if (!this.buffer || this.bufferKey !== nextKey) {
        this.disposeBuffer();
        this.buffer = new ReplayChunkBuffer({
          symbol: input.symbol,
          baseTimeframe: panelBaseTf,
          fetcher: input.fetcher,
        });
        this.bufferKey = nextKey;
        try {
          await this.buffer.loadInitialWindow(input.cursorSec, 300, {
            awaitForwardBuffer: false,
          });
        } catch {
          if (this.disposed) return null;
          return null;
        }
      } else {
        this.buffer.prefetchForwardIfNeeded(input.cursorSec);
        if (!this.buffer.hasDataAtOrBefore(input.cursorSec) || this.buffer.getRemainingBarsAhead(input.cursorSec) === 0) {
          try {
            await this.buffer.ensureForwardBuffer(input.cursorSec);
          } catch {
            if (this.disposed) return null;
          }
        }
      }

      if (this.disposed || !this.buffer) return null;
      baseBars = this.buffer.getBaseBarsUpTo(input.cursorSec);
    }

    const aggregated = aggregateBaseBarsUpToCursor(
      baseBars,
      input.timeframe,
      input.cursorSec,
      input.boundaryOffsetSeconds,
    );

    const prevLastTime = this.lastCandles[this.lastCandles.length - 1]?.time ?? null;
    const nextLast = aggregated[aggregated.length - 1] ?? null;
    const incremental = Boolean(
      isForwardStep
      && nextLast !== null
      && prevLastTime !== null
      && aggregated.length >= this.lastCandles.length
      && aggregated.length - this.lastCandles.length <= 1
      && nextLast.time >= prevLastTime,
    );

    this.lastSymbol = panelSym;
    this.lastTimeframe = input.timeframe;
    this.lastCursorSec = input.cursorSec;
    this.lastCandles = aggregated;

    return {
      candles: aggregated,
      latestCandle: nextLast,
      incremental,
    };
  }

  reset(): void {
    this.disposeBuffer();
    this.lastSymbol = null;
    this.lastTimeframe = null;
    this.lastCursorSec = null;
    this.lastCandles = [];
  }

  dispose(): void {
    this.disposed = true;
    this.reset();
  }

  private disposeBuffer(): void {
    this.buffer?.dispose();
    this.buffer = null;
    this.bufferKey = null;
  }
}
