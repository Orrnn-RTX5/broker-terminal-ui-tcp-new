// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CreatePriceLineOptions,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesMarker,
  SeriesType,
  Time,
} from 'lightweight-charts';
import { useAppStore } from '../../store/useAppStore';
import {
  REPLAY_JOURNAL_RING_CAPACITY,
  REPLAY_ROW_HEIGHT,
  REPLAY_UI_THROTTLE_MS,
  VisualReplayBottomTabs,
  VisualReplayConnectorPrimitive,
  VisualReplayController,
  VisualReplayJournalRing,
  VisualReplayToolbar,
  type VisualReplayCommand,
  type VisualReplayDeal,
  type VisualReplayOrder,
} from './index';

// React 19 act environment flag for JSDOM createRoot tests without @testing-library/react.
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

interface MockPriceLineHandle {
  line: IPriceLine;
  options: Record<string, unknown>;
  applyCalls: number;
}

function createMockChartRig(visibleFrom = 1000, visibleTo = 2000) {
  const createdPriceLines: MockPriceLineHandle[] = [];
  const removedPriceLines: IPriceLine[] = [];
  const attachedPrimitives: ISeriesPrimitive<Time>[] = [];
  const detachedPrimitives: ISeriesPrimitive<Time>[] = [];
  const updateCalls: Array<Record<string, unknown>> = [];
  const setDataCalls: Array<unknown[]> = [];
  const volumeUpdateCalls: Array<Record<string, unknown>> = [];
  const volumeSetDataCalls: Array<unknown[]> = [];
  const markerBatches: SeriesMarker<Time>[][] = [];
  let markerDetached = false;

  const chart = {
    timeScale: () => ({
      getVisibleRange: () => ({ from: visibleFrom as Time, to: visibleTo as Time }),
      timeToCoordinate: (t: Time) => {
        const num = Number(t);
        if (!Number.isFinite(num)) return null;
        return (num - visibleFrom) * 0.5;
      },
    }),
  } as unknown as IChartApi;

  const series = {
    update: vi.fn((bar: Record<string, unknown>) => {
      updateCalls.push(bar);
    }),
    setData: vi.fn((data: unknown[]) => {
      setDataCalls.push(data);
    }),
    data: vi.fn(() => [{ time: 940 as Time, open: 1.1, high: 1.102, low: 1.099, close: 1.101 }]),
    priceToCoordinate: (price: number) => 500 - (price - 1.1) * 10000,
    createPriceLine: vi.fn((opts: CreatePriceLineOptions) => {
      const handle: MockPriceLineHandle = {
        options: { ...opts },
        applyCalls: 0,
        line: {
          applyOptions: vi.fn((next: Partial<CreatePriceLineOptions>) => {
            Object.assign(handle.options, next);
            handle.applyCalls += 1;
          }),
          options: () => handle.options as CreatePriceLineOptions,
        } as unknown as IPriceLine,
      };
      createdPriceLines.push(handle);
      return handle.line;
    }),
    removePriceLine: vi.fn((line: IPriceLine) => {
      removedPriceLines.push(line);
    }),
    attachPrimitive: vi.fn((primitive: ISeriesPrimitive<Time>) => {
      attachedPrimitives.push(primitive);
      primitive.attached?.({
        chart,
        series,
        requestUpdate: vi.fn(),
      });
    }),
    detachPrimitive: vi.fn((primitive: ISeriesPrimitive<Time>) => {
      detachedPrimitives.push(primitive);
      primitive.detached?.();
    }),
  } as unknown as ISeriesApi<SeriesType>;

  const volumeSeries = {
    update: vi.fn((point: Record<string, unknown>) => {
      volumeUpdateCalls.push(point);
    }),
    setData: vi.fn((data: unknown[]) => {
      volumeSetDataCalls.push(data);
    }),
  } as unknown as ISeriesApi<SeriesType>;

  const markersFactory = vi.fn((_targetSeries: ISeriesApi<SeriesType>, initialMarkers: SeriesMarker<Time>[]) => {
    markerBatches.push([...initialMarkers]);
    return {
      setMarkers: vi.fn((markers: SeriesMarker<Time>[]) => {
        markerBatches.push([...markers]);
      }),
      markers: () => markerBatches[markerBatches.length - 1] ?? [],
      detach: vi.fn(() => {
        markerDetached = true;
      }),
    };
  });

  return {
    chart,
    series,
    volumeSeries,
    markersFactory,
    createdPriceLines,
    removedPriceLines,
    attachedPrimitives,
    detachedPrimitives,
    updateCalls,
    setDataCalls,
    volumeUpdateCalls,
    volumeSetDataCalls,
    markerBatches,
    isMarkerDetached: () => markerDetached,
  };
}

function createMountedRoot() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  return {
    container,
    render: async (node: React.ReactNode) => {
      await act(async () => {
        root.render(node);
      });
    },
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('STEP-17 VisualReplay suite', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('streams TypedArray deltas strictly via series.update(), never setData(), and coalesces multiple packets to <= 1 rAF', () => {
    let nextRafId = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    const scheduleFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.set(id, cb);
      return id;
    });
    const cancelFrame = vi.fn((id: number) => {
      rafQueue.delete(id);
    });

    const rig = createMockChartRig();
    const controller = new VisualReplayController({
      symbol: 'EURUSD',
      timeframe: 'M1',
      scheduleFrame,
      cancelFrame,
    });
    controller.attachChart(rig.chart, rig.series, {
      volumeSeries: rig.volumeSeries,
      markersFactory: rig.markersFactory as never,
    });

    // Enqueue 25 synchronous frame packets across two unique bar timestamps (1000 & 1060).
    for (let i = 0; i < 25; i += 1) {
      const timeSec = i < 15 ? 1000 : 1060;
      const closePrice = 1.1 + i * 0.0001;
      const bars = new Float64Array([
        timeSec,
        1.1,
        closePrice + 0.0002,
        1.0995,
        closePrice,
        100 + i,
      ]);
      controller.enqueueFrame({
        seq: i + 1,
        replayTimeMs: (timeSec + i) * 1000,
        bid: closePrice,
        ask: closePrice + 0.00015,
        bars,
      });
    }

    // Only ONE rAF should be scheduled for the 25 synchronous frames!
    expect(scheduleFrame).toHaveBeenCalledTimes(1);
    expect(rig.updateCalls).toHaveLength(0);
    expect(rig.setDataCalls).toHaveLength(0);

    // Flush the single queued rAF frame.
    const [[rafId, rafCb]] = Array.from(rafQueue.entries());
    rafQueue.delete(rafId);
    rafCb(16.6);

    // Never calls setData() mid-replay; applies coalesced ascending bars via update() only.
    expect(rig.setDataCalls).toHaveLength(0);
    expect(rig.volumeSetDataCalls).toHaveLength(0);
    expect(rig.updateCalls).toHaveLength(2);
    expect(rig.updateCalls[0]).toMatchObject({ time: 1000 });
    expect(rig.updateCalls[1]).toMatchObject({ time: 1060 });
    expect(rig.volumeUpdateCalls).toHaveLength(2);

    const metrics = controller.getMetrics();
    expect(metrics.enqueuedPackets).toBe(25);
    expect(metrics.rafFlushes).toBe(1);
    expect(metrics.seriesSetDataCalls).toBe(0);
    expect(metrics.seriesUpdateCalls).toBe(2);

    controller.dispose();
  });

  it('pools PriceLines across Bid/Ask/Entry/SL/TP/Pending updates and sorts LWC v5 markers by ascending time', () => {
    const rig = createMockChartRig();
    const controller = new VisualReplayController({
      symbol: 'EURUSD',
      timeframe: 'M5',
    });
    controller.attachChart(rig.chart, rig.series, {
      markersFactory: rig.markersFactory as never,
    });

    const priceLevels1 = new Float64Array([
      2, 1.1025, 701, 0, // entry BUY
      3, 1.099, 701, 0,  // sl
      4, 1.108, 701, 0,  // tp
      5, 1.095, 801, 0,  // pending
    ]);

    controller.enqueueFrame({
      seq: 1,
      replayTimeMs: 1_200_000,
      bid: 1.103,
      ask: 1.1032,
      priceLevels: priceLevels1,
      markers: [
        { id: 'm-close', time: 1400, side: 'BUY', lifecycle: 'close', price: 1.106, text: 'CLOSE' },
        { id: 'm-open', time: 1100, side: 'BUY', lifecycle: 'open', price: 1.1025, text: 'OPEN' },
      ],
    });
    controller.flushNow();

    // 2 quote lines (bid, ask) + 4 trade level lines = 6 pooled lines created once.
    const initialPoolCount = controller.getPriceLinePoolSize();
    expect(initialPoolCount).toBe(6);
    expect(controller.getActivePriceLineCount()).toBe(6);
    expect(rig.createdPriceLines).toHaveLength(6);

    // Markers synced sorted ascending by time: m-open (1100) before m-close (1400).
    const latestMarkers = rig.markerBatches[rig.markerBatches.length - 1];
    expect(latestMarkers.map((m) => [m.id, Number(m.time)])).toEqual([
      ['m-open', 1100],
      ['m-close', 1400],
    ]);

    // Second frame changes bid/ask and removes TP/Pending levels -> reuses pool without creating new lines.
    controller.enqueueFrame({
      seq: 2,
      replayTimeMs: 1_210_000,
      bid: 1.1045,
      ask: 1.1047,
      priceLevels: new Float64Array([
        2, 1.1025, 701, 0,
        3, 1.101, 701, 0,
      ]),
    });
    controller.flushNow();

    expect(rig.createdPriceLines).toHaveLength(6);
    expect(controller.getPriceLinePoolSize()).toBe(6);
    expect(controller.getActivePriceLineCount()).toBe(4);
    expect(controller.getMetrics().priceLineReuseCalls).toBeGreaterThan(0);

    // Excess pool lines should be hidden via lineVisible: false.
    expect(rig.createdPriceLines[4].options.lineVisible).toBe(false);
    expect(rig.createdPriceLines[5].options.lineVisible).toBe(false);
    // Series setData must still remain untouched.
    expect(rig.setDataCalls).toHaveLength(0);

    controller.dispose();
  });

  it('renders dotted entry->exit connectors culled strictly to visible chart time range', () => {
    const rig = createMockChartRig(1000, 2000);
    const controller = new VisualReplayController();
    controller.attachChart(rig.chart, rig.series, {
      markersFactory: rig.markersFactory as never,
    });

    controller.enqueueFrame({
      seq: 1,
      replayTimeMs: 2_100_000,
      connectors: [
        {
          id: 'conn-offscreen-left',
          ticket: 1,
          side: 'BUY',
          entryTime: 200,
          entryPrice: 1.1,
          exitTime: 400,
          exitPrice: 1.102,
          profit: 20,
        },
        {
          id: 'conn-visible',
          ticket: 2,
          side: 'BUY',
          entryTime: 1100,
          entryPrice: 1.101,
          exitTime: 1500,
          exitPrice: 1.105,
          profit: 40,
        },
        {
          id: 'conn-straddle',
          ticket: 3,
          side: 'SELL',
          entryTime: 1800,
          entryPrice: 1.106,
          exitTime: 2300,
          exitPrice: 1.108,
          profit: -25,
        },
      ],
    });
    controller.flushNow();

    const primitive = controller.getConnectorPrimitive();
    expect(primitive).toBeInstanceOf(VisualReplayConnectorPrimitive);

    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      lineCap: 'butt',
      lineWidth: 1,
      strokeStyle: 'black',
    };

    const view = primitive!.paneViews()[0];
    view.renderer()?.draw({
      useBitmapCoordinateSpace: (cb) => {
        cb({
          context: ctx as unknown as CanvasRenderingContext2D,
          bitmapSize: { width: 800, height: 400 },
          mediaSize: { width: 800, height: 400 },
          horizontalPixelRatio: 1,
          verticalPixelRatio: 1,
        });
      },
      useMediaCoordinateSpace: vi.fn(),
    });

    expect(ctx.setLineDash).toHaveBeenCalledWith([3, 3]);
    expect(primitive!.getLastDrawnCount()).toBe(2);
    expect(ctx.stroke).toHaveBeenCalledTimes(2);

    controller.dispose();
  });

  it('enforces 50,000-line VisualReplayJournalRing capacity with O(1) wrap eviction', () => {
    const ring = new VisualReplayJournalRing();
    expect(ring.maxCapacity).toBe(50_000);
    expect(REPLAY_JOURNAL_RING_CAPACITY).toBe(50_000);

    const totalPush = 50_150;
    for (let i = 0; i < totalPush; i += 1) {
      ring.push({
        time: 1_700_000_000 + i,
        level: i % 10 === 0 ? 'warn' : 'info',
        source: 'TesterEA',
        message: `Line ${i}`,
      });
    }

    expect(ring.length).toBe(50_000);
    expect(ring.totalWritten).toBe(50_150);
    expect(ring.at(0)?.seq).toBe(150);
    expect(ring.at(0)?.message).toBe('Line 150');
    expect(ring.at(49_999)?.seq).toBe(50_149);
    expect(ring.at(49_999)?.message).toBe('Line 50149');
    expect(ring.slice(0, 3).map((e) => e.seq)).toEqual([150, 151, 152]);
  });

  it('throttles bottom-tab UI snapshot emissions to 10 Hz (100 ms)', () => {
    let fakeNow = 1_000;
    const controller = new VisualReplayController({
      uiThrottleMs: REPLAY_UI_THROTTLE_MS,
      now: () => fakeNow,
    });

    const receivedCounts: number[] = [];
    const unsubscribe = controller.subscribeThrottledState((snap) => {
      receivedCounts.push(snap.operations.length);
    });
    // Initial synchronous emission on subscribe.
    expect(receivedCounts).toEqual([0]);

    // Enqueue 6 bursts inside a single 90ms window (faster than 10 Hz).
    for (let i = 1; i <= 6; i += 1) {
      fakeNow += 15;
      controller.enqueueFrame({
        seq: i,
        replayTimeMs: 1_700_000_000_000 + i * 1000,
        operations: [
          {
            id: `op-${i}`,
            time: 1_700_000_000 + i,
            ticket: 100 + i,
            action: 'MARKET_BUY',
            symbol: 'EURUSD',
            volume: 0.1,
            price: 1.101,
            status: 'ok',
            details: `Order #${100 + i}`,
          },
        ],
      });
      controller.flushNow();
    }

    // Immediate emit only once on the first eligible burst, subsequent bursts buffered behind timer.
    expect(receivedCounts).toEqual([0, 1]);

    // Advance past 100ms throttle window -> single trailing snapshot delivers all 6 accumulated ops.
    fakeNow += 120;
    vi.advanceTimersByTime(120);
    expect(receivedCounts).toEqual([0, 1, 6]);

    unsubscribe();
    controller.dispose();
  });

  it('supports VisualReplayToolbar playback, bar/tick steps, 1x..100x speed, skip-to-date, and keyboard shortcuts (ignoring inputs)', async () => {
    const commands: VisualReplayCommand[] = [];
    const onClose = vi.fn();
    const controller = new VisualReplayController({
      symbol: 'GBPUSD',
      timeframe: 'M15',
      onCommand: (cmd) => commands.push(cmd),
    });

    const mounted = createMountedRoot();
    await mounted.render(
      React.createElement(VisualReplayToolbar, {
        controller,
        onClose,
      }),
    );

    const playBtn = mounted.container.querySelector('[data-testid="replay-play-pause"]') as HTMLButtonElement;
    expect(playBtn).not.toBeNull();

    // Space toggles Play -> Pause when focus is not in an input.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    });
    expect(controller.getPlaybackState().status).toBe('playing');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    });
    expect(controller.getPlaybackState().status).toBe('paused');

    // Typing Space inside the date input must NOT trigger Play/Pause.
    const dateInput = mounted.container.querySelector('[data-testid="replay-skip-date-input"]') as HTMLInputElement;
    await act(async () => {
      dateInput.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    });
    expect(controller.getPlaybackState().status).toBe('paused');

    // F12 -> step_bar; Shift+F12 -> step_tick.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F12', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F12', shiftKey: true, bubbles: true }));
    });

    // Speed change to 50x via select and clamped preset.
    const speedSelect = mounted.container.querySelector('[data-testid="replay-speed-select"]') as HTMLSelectElement;
    await act(async () => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
      descriptor?.set?.call(speedSelect, '50');
      speedSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(controller.getPlaybackState().speed).toBe(50);

    // Skip to date submission.
    await act(async () => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      descriptor?.set?.call(dateInput, '2025-02-01T12:00');
      dateInput.dispatchEvent(new Event('input', { bubbles: true }));
      dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const skipSubmit = mounted.container.querySelector('[data-testid="replay-skip-date-submit"]') as HTMLButtonElement;
    await act(async () => {
      skipSubmit.click();
    });

    const closeBtn = mounted.container.querySelector('[data-testid="replay-close-btn"]') as HTMLButtonElement;
    await act(async () => {
      closeBtn.click();
    });

    expect(commands).toEqual([
      { type: 'play' },
      { type: 'pause' },
      { type: 'step_bar' },
      { type: 'step_tick' },
      { type: 'set_speed', speed: 50 },
      { type: 'skip_to_date', targetTimeMs: Date.parse('2025-02-01T12:00:00Z') },
      { type: 'close' },
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);

    await mounted.unmount();
    controller.dispose();
  });

  it('virtualizes VisualReplayBottomTabs at 30px row density across Trade, History modes, Operations, and 50k Journal lines', async () => {
    const controller = new VisualReplayController({
      symbol: 'EURUSD',
      timeframe: 'H1',
      uiThrottleMs: 100,
    });

    const deals: VisualReplayDeal[] = Array.from({ length: 180 }, (_, idx) => ({
      ticket: 10_000 + idx,
      orderTicket: 20_000 + idx,
      positionId: 30_000 + Math.floor(idx / 2),
      time: 1_700_000_000 + idx * 60,
      symbol: 'EURUSD',
      type: idx % 2 === 0 ? 'buy' : 'sell',
      direction: idx % 2 === 0 ? 'in' : 'out',
      volume: 0.25,
      price: 1.102 + idx * 0.0001,
      commission: -1.5,
      swap: -0.2,
      profit: idx % 2 === 0 ? 0 : (idx % 4 === 1 ? 42.5 : -18.0),
      comment: `Deal #${idx}`,
      digits: 5,
    }));

    const orders: VisualReplayOrder[] = Array.from({ length: 40 }, (_, idx) => ({
      ticket: 20_000 + idx,
      openTime: 1_700_000_000 + idx * 60,
      symbol: 'EURUSD',
      type: idx % 2 === 0 ? 'buy limit' : 'sell stop',
      volumeRequested: 0.25,
      volumeFilled: 0.25,
      price: 1.1 + idx * 0.0002,
      state: 'filled',
      digits: 5,
    }));

    // Push 50,020 journal lines so the 50,000-line ring buffer wraps (first 20 evicted).
    const journalBatch = Array.from({ length: 50_020 }, (_, i) => ({
      time: 1_700_000_000 + i,
      level: (i === 50_015 ? 'error' : 'info') as 'error' | 'info',
      source: 'ReplayEngine',
      message: i === 50_015 ? 'Margin call check spike' : `Tick log #${i}`,
    }));

    controller.enqueueFrame({
      seq: 1,
      replayTimeMs: 1_700_050_000_000,
      account: {
        balance: 10_240,
        equity: 10_310,
        margin: 220,
        freeMargin: 10_090,
        marginLevel: 4686.36,
        floatingPnL: 70,
        currency: 'USD',
      },
      positions: [
        {
          ticket: 9001,
          symbol: 'EURUSD',
          side: 'BUY',
          volume: 0.5,
          openTime: 1_700_001_000,
          openPrice: 1.101,
          currentPrice: 1.1024,
          sl: 1.098,
          tp: 1.11,
          swap: -0.4,
          commission: -2.0,
          profit: 70,
          digits: 5,
        },
      ],
      deals,
      orders,
      operations: [
        {
          id: 'op-9001',
          time: 1_700_001_000,
          ticket: 9001,
          action: 'POSITION_OPEN',
          symbol: 'EURUSD',
          volume: 0.5,
          price: 1.101,
          status: 'ok',
          details: 'Filled instantaneously',
        },
      ],
      journalEntries: journalBatch,
    });
    controller.flushNow();

    const mounted = createMountedRoot();
    await mounted.render(
      React.createElement(VisualReplayBottomTabs, {
        controller,
        virtualViewportHeight: 180,
        overscan: 2,
      }),
    );

    // Trade tab: 30px row height.
    expect(REPLAY_ROW_HEIGHT).toBe(30);
    const tradeRow = mounted.container.querySelector('[data-testid="replay-trade-row-9001"]') as HTMLTableRowElement;
    expect(tradeRow).not.toBeNull();
    expect(tradeRow.style.height).toBe('30px');

    // History tab + 4 sub-views with virtualized deals slice.
    await act(async () => {
      (mounted.container.querySelector('[data-testid="replay-tab-history"]') as HTMLButtonElement).click();
    });
    const renderedDealRows = mounted.container.querySelectorAll('[data-testid^="replay-history-row-deal-"]');
    // 180px viewport / 30px = 6 visible rows + overscan 2 => ~8-10 DOM rows out of 180 deals.
    expect(renderedDealRows.length).toBeGreaterThan(0);
    expect(renderedDealRows.length).toBeLessThan(15);

    for (const mode of ['positions', 'orders', 'orders-and-deals'] as const) {
      await act(async () => {
        (mounted.container.querySelector(`[data-testid="replay-history-mode-${mode}"]`) as HTMLButtonElement).click();
      });
      const rows = mounted.container.querySelectorAll('tbody tr.rtx-trade-row');
      expect(rows.length).toBeGreaterThan(0);
    }

    // Operations tab.
    await act(async () => {
      (mounted.container.querySelector('[data-testid="replay-tab-operations"]') as HTMLButtonElement).click();
    });
    expect(mounted.container.querySelector('[data-testid="replay-op-row-op-9001"]')).not.toBeNull();

    // Journal tab (50,000 wrapped rows in ring buffer, virtualized to <= 15 DOM rows).
    await act(async () => {
      (mounted.container.querySelector('[data-testid="replay-tab-journal"]') as HTMLButtonElement).click();
    });
    const ringStats = mounted.container.querySelector('[data-testid="replay-journal-ring-stats"]')?.textContent ?? '';
    expect(ringStats).toContain('50,000');
    expect(ringStats).toContain('50,020');

    const mountedJournalRows = mounted.container.querySelectorAll('[data-testid^="replay-journal-row-"]');
    expect(mountedJournalRows.length).toBeGreaterThan(0);
    expect(mountedJournalRows.length).toBeLessThan(20);

    // Filter Journal to 'error' level -> finds wrapped error log line 50015.
    await act(async () => {
      (mounted.container.querySelector('[data-testid="replay-journal-level-error"]') as HTMLButtonElement).click();
    });
    const errorRows = mounted.container.querySelectorAll('[data-testid^="replay-journal-row-"]');
    expect(errorRows).toHaveLength(1);
    expect(errorRows[0].textContent).toContain('Margin call check spike');

    await mounted.unmount();
    controller.dispose();
  });

  it('tears down completely on dispose() without mutating live useAppStore state or live drawings', () => {
    // Seed live store baseline to confirm strict isolation.
    const liveBefore = useAppStore.getState();
    const initialTicksRef = liveBefore.ticks;
    const initialPositionsRef = liveBefore.positions;
    const initialOrdersRef = liveBefore.orders;
    const initialTradesRef = liveBefore.trades;
    const initialAccountRef = liveBefore.account;
    const initialAccountBalance = liveBefore.account?.balance ?? null;
    const initialPositionsLen = liveBefore.positions.length;
    const initialOrdersLen = liveBefore.orders.length;

    let cancelledHandle: number | null = null;
    const rig = createMockChartRig();
    const controller = new VisualReplayController({
      symbol: 'XAUUSD',
      timeframe: 'M5',
      scheduleFrame: () => 42,
      cancelFrame: (id) => {
        cancelledHandle = id;
      },
    });
    controller.attachChart(rig.chart, rig.series, {
      markersFactory: rig.markersFactory as never,
    });

    // Apply a frame with price lines, markers, connectors, positions, deals, orders.
    controller.enqueueFrame({
      seq: 1,
      replayTimeMs: 1_700_002_000_000,
      bid: 2025.4,
      ask: 2025.8,
      bars: new Float64Array([1_700_002_000, 2024, 2026, 2023.5, 2025.4, 300]),
      priceLevels: new Float64Array([2, 2024.5, 501, 0]),
      markers: [{ id: 'm1', time: 1_700_002_000, side: 'BUY', lifecycle: 'open', price: 2024.5 }],
      connectors: [{
        id: 'c1',
        ticket: 501,
        side: 'BUY',
        entryTime: 1_700_001_000,
        entryPrice: 2020,
        exitTime: 1_700_002_000,
        exitPrice: 2024,
        profit: 400,
      }],
      journalEntries: [{ time: 1_700_002_000, level: 'trade', source: 'EA', message: 'Opened ticket 501' }],
    });
    controller.flushNow();

    // Queue one more frame to leave an active rAF handle pending at dispose().
    controller.enqueueFrame({
      seq: 2,
      replayTimeMs: 1_700_002_060_000,
      bid: 2026.1,
    });

    controller.dispose();

    expect(cancelledHandle).toBe(42);
    expect(rig.removedPriceLines).toHaveLength(rig.createdPriceLines.length);
    expect(rig.isMarkerDetached()).toBe(true);
    expect(rig.markerBatches[rig.markerBatches.length - 1]).toEqual([]);
    expect(rig.detachedPrimitives).toHaveLength(1);
    expect(controller.getConnectorPrimitive()).toBeNull();
    expect(controller.getPlaybackState().disposed).toBe(true);
    expect(controller.getJournalRing().length).toBe(0);
    expect(rig.setDataCalls).toHaveLength(0);

    // Live terminal store must be 100% untouched.
    const liveAfter = useAppStore.getState();
    expect(liveAfter.ticks).toBe(initialTicksRef);
    expect(liveAfter.positions).toBe(initialPositionsRef);
    expect(liveAfter.orders).toBe(initialOrdersRef);
    expect(liveAfter.trades).toBe(initialTradesRef);
    expect(liveAfter.account).toBe(initialAccountRef);
    expect(liveAfter.account?.balance ?? null).toBe(initialAccountBalance);
    expect(liveAfter.positions).toHaveLength(initialPositionsLen);
    expect(liveAfter.orders).toHaveLength(initialOrdersLen);
  });

  it('contains zero hardcoded hex colors, rgb/rgba literals, or font-face declarations in visual-replay files', () => {
    const dir = __dirname;
    const files = fs.readdirSync(dir).filter((name) => /\.(ts|tsx|css)$/.test(name));
    expect(files.length).toBeGreaterThanOrEqual(4);

    // Construct checks dynamically so the test file itself never introduces literal color/font patterns.
    const hexColorRegex = new RegExp('#[0-9a-fA-F]{3,8}\\b', 'g');
    const rgbFnRegex = new RegExp('\\brgba?\\s*\\(', 'gi');
    const fontFaceRegex = new RegExp('@' + 'font-face', 'gi');

    for (const fileName of files) {
      const content = fs.readFileSync(path.join(dir, fileName), 'utf8');
      expect(content.match(hexColorRegex) ?? [], `${fileName} hex color check`).toEqual([]);
      expect(content.match(rgbFnRegex) ?? [], `${fileName} rgb/rgba check`).toEqual([]);
      expect(content.match(fontFaceRegex) ?? [], `${fileName} font-face check`).toEqual([]);
    }
  });
});
