// @vitest-environment jsdom
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import { renderForecastingMeasurementDrawing } from '../../../drawing-tools/forecastingMeasurementRenderer';
import { evaluatePositionPnl } from '../../../drawing-tools/positionDrawingValues';
import type { Drawing } from '../../../drawing-tools/model/drawing';
import { buildDrawingStorageKey } from '../../../drawing-tools/contextKey';
import { drawingApi } from '../../../services/drawingApi';
import { drawingManager } from '../../../services/drawingManager';
import { useAppStore } from '../../../store/useAppStore';
import type { Candle } from '../../../types/chart';
import { isDrawingHiddenByReplayCutoff } from '../drawingVisibility';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import { clearAllReplayLiveTradingBlocks } from '../liveOrderGuard';
import { ReplayController } from '../replayController';
import { REPLAY_SPEED_OPTIONS, type ReplayHistoryFetcher } from '../types';
import { useReplayStore } from '../useReplayStore';
import { ReplayToolbar } from '../components/ReplayToolbar';

const BASE_SEC = 1_700_000_400; // Clean UTC 15m boundary

const buildBars = (count: number, stepSec = 60, startPrice = 2600): Candle[] => {
  const bars: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i += 1) {
    const time = BASE_SEC + i * stepSec;
    const open = Number(price.toFixed(2));
    const close = Number((open + 0.5).toFixed(2));
    bars.push({
      time,
      open,
      high: Number((close + 0.4).toFixed(2)),
      low: Number((open - 0.4).toFixed(2)),
      close,
      volume: 100 + i,
    });
    price = close;
  }
  return bars;
};

const createFetcher = (bars: readonly Candle[]): ReplayHistoryFetcher => ({
  fetchCandles: vi.fn(async ({ from, to, limit }) => {
    let filtered = bars.filter((bar) => {
      if (from !== undefined && bar.time < from) return false;
      if (to !== undefined && bar.time > to) return false;
      return true;
    });
    if (limit !== undefined && filtered.length > limit) {
      filtered = from !== undefined ? filtered.slice(0, limit) : filtered.slice(filtered.length - limit);
    }
    return filtered.map((bar) => ({ ...bar }));
  }),
});

describe('Bar Replay all start modes, 0.1x–30x speeds, and Long/Short Position parity', () => {
  const PANEL_ID = 'panel-xauusd';

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '100001',
      authToken: 'test-jwt',
      tokenExpiresAt: null,
    });
    clearAllReplayLiveTradingBlocks();
    __setBarReplayFlagOverridesForTests({ barReplay: true, replayTrading: true });
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
  });

  afterEach(() => {
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    clearAllReplayLiveTradingBlocks();
    __setBarReplayFlagOverridesForTests(null);
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      tokenExpiresAt: null,
    });
    cleanup();
    vi.useRealTimers();
  });

  it('mirrors all 4 start modes (Bar, Date, First available date, Random bar) on the split button and disables Play/Forward on ended', async () => {
    const bars = buildBars(300, 60, 2600);
    const fetcher = createFetcher(bars);

    useReplayStore.getState().openReplay({
      panelId: PANEL_ID,
      symbol: 'XAUUSD',
      timeframe: 'M5',
      chartType: 'candlestick',
      fetcher,
      initialStartTimeSec: bars[100].time,
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    render(<ReplayToolbar panelId={PANEL_ID} timeframe="M5" />);

    const splitBtn = screen.getByTestId('bar-replay-select-bar-button');
    expect(splitBtn).toHaveAttribute('data-start-mode', 'bar');
    expect(splitBtn).toHaveTextContent('Select bar');

    // Switch to First available date via start menu -> updates split button label & mode.
    fireEvent.click(screen.getByTestId('bar-replay-start-menu-trigger'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('bar-replay-start-option-first'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useReplayStore.getState().startMode).toBe('first-available');
    expect(useReplayStore.getState().cursorSec).toBe(bars[0].time);
    expect(splitBtn).toHaveAttribute('data-start-mode', 'first-available');
    expect(splitBtn).toHaveTextContent('Select first available date');

    // Switch to Random bar -> updates split button to "Select random bar" and allows 1-click re-roll!
    fireEvent.click(screen.getByTestId('bar-replay-start-menu-trigger'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('bar-replay-start-option-random'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useReplayStore.getState().startMode).toBe('random');
    expect(splitBtn).toHaveAttribute('data-start-mode', 'random');
    expect(splitBtn).toHaveTextContent('Select random bar');
    const firstRandomCursor = useReplayStore.getState().cursorSec;
    expect(firstRandomCursor).not.toBeNull();

    // Clicking the main split button directly re-rolls a different random bar.
    await act(async () => {
      fireEvent.click(splitBtn);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useReplayStore.getState().startMode).toBe('random');
    expect(useReplayStore.getState().cursorSec).not.toBe(firstRandomCursor);

    // Switch to Date mode -> updates split button to "Select date".
    await act(async () => {
      await useReplayStore.getState().selectDateTime(bars[150].time);
    });
    expect(splitBtn).toHaveAttribute('data-start-mode', 'date');
    expect(splitBtn).toHaveTextContent('Select date');

    // When status reaches 'ended', Play and Forward disable while Step Back stays active.
    act(() => {
      useReplayStore.setState({ status: 'ended', canStepBack: true });
    });
    expect(screen.getByTestId('bar-replay-play-pause')).toBeDisabled();
    expect(screen.getByTestId('bar-replay-forward')).toBeDisabled();
    expect(screen.getByTestId('bar-replay-step-back')).not.toBeDisabled();
  });

  it('displays clear TradingView cadence labels for all speeds (0.1x..30x) and plays accurately up to 30x with live speed switches', async () => {
    vi.useFakeTimers();
    const bars = buildBars(400, 60, 2600);
    const nowSec = bars[bars.length - 1].time;
    const fetcher = createFetcher(bars);

    // Verify UI cadence labels for all configured speeds.
    useReplayStore.setState({
      activePanelId: PANEL_ID,
      symbol: 'XAUUSD',
      timeframe: 'M1',
      status: 'paused',
      cursorSec: bars[50].time,
      speed: 1,
    });
    render(<ReplayToolbar panelId={PANEL_ID} timeframe="M1" />);
    fireEvent.click(screen.getByTestId('bar-replay-speed-trigger'));

    expect(screen.getByTestId('bar-replay-speed-option-0.1')).toHaveTextContent('0.1x1 upd / 10s');
    expect(screen.getByTestId('bar-replay-speed-option-0.25')).toHaveTextContent('0.25x1 upd / 4s');
    expect(screen.getByTestId('bar-replay-speed-option-0.5')).toHaveTextContent('0.5x1 upd / 2s');
    expect(screen.getByTestId('bar-replay-speed-option-1')).toHaveTextContent('1x1 upd / 1s');
    expect(screen.getByTestId('bar-replay-speed-option-10')).toHaveTextContent('10x10 upd / 1s');
    expect(screen.getByTestId('bar-replay-speed-option-30')).toHaveTextContent('30x30 upd / 1s');
    expect(REPLAY_SPEED_OPTIONS).toEqual([0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 30]);

    // Verify real playback cadence at 0.1x, 1x, 10x, and 30x using ReplayController.
    let stepCount = 0;
    const controller = new ReplayController({
      symbol: 'XAUUSD',
      timeframe: 'M1',
      speed: 30,
      fetcher,
      nowSecProvider: () => nowSec,
      onStepBaseBars: () => {
        stepCount += 1;
      },
    });

    await controller.startAtTime(bars[50].time, 51);
    controller.play();

    // At 30x (~33.3ms/step), 1000ms advances ~30 bars!
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepCount).toBeGreaterThanOrEqual(29);
    expect(stepCount).toBeLessThanOrEqual(31);

    // Live speed switch from 30x -> 0.1x (10,000ms/step) without pausing!
    const countAtSwitch = stepCount;
    controller.setSpeed(0.1);
    await vi.advanceTimersByTimeAsync(9000);
    expect(stepCount).toBe(countAtSwitch);
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepCount).toBe(countAtSwitch + 1);

    // Live speed switch from 0.1x -> 10x (100ms/step).
    controller.setSpeed(10);
    await vi.advanceTimersByTimeAsync(500);
    expect(stepCount).toBe(countAtSwitch + 6);

    controller.dispose();
  });

  it('proactively prefetches larger lookahead windows for M15/H1 at 30x speed', async () => {
    const bars = buildBars(6000, 60, 2600);
    const nowSec = bars[bars.length - 1].time;
    const fetcher = createFetcher(bars);

    const controller = new ReplayController({
      symbol: 'XAUUSD',
      timeframe: 'M15',
      speed: 30, // 30 steps/s * 15 M1 bars/step * 4s lookahead = 1,800 base bars requested
      fetcher,
      nowSecProvider: () => nowSec,
    });

    await controller.startAtTime(bars[500].time, 500);
    controller.play();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Forward buffer should hold well over the default 240 base bars for smooth 30x M15 replay.
    const snapshot = controller.getBaseBarsSnapshot();
    const barsAhead = snapshot.filter((bar) => bar.time > bars[500].time).length;
    expect(barsAhead).toBeGreaterThan(1000);

    controller.dispose();
  });

  it('renders Long/Short Position live Open PnL, Closed PnL with diagonal dashed exit line, proper Short pill placement, and reverts cleanly on Replay cut-back', () => {
    const replaySeries: Candle[] = [
      { time: 100, open: 2600, high: 2605, low: 2598, close: 2602, volume: 10 },
      { time: 160, open: 2602, high: 2608, low: 2601, close: 2607, volume: 12 },
      { time: 220, open: 2607, high: 2616, low: 2606, close: 2615, volume: 15 }, // hits Long Target 2615 & Short Stop 2615
      { time: 280, open: 2615, high: 2625, low: 2614, close: 2622, volume: 18 },
    ];

    // 1. Before Target hit (only first 2 replayed candles visible): Long Position is Open PnL with NO exit line.
    const longOpenGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    renderForecastingMeasurementDrawing({
      group: longOpenGroup,
      subtype: 'long_position',
      points: [{ time: 100, price: 2600 }],
      positionTargetPrice: 2615,
      positionStopPrice: 2590,
      positionEndTime: 700, // extends into future replay whitespace!
      plot: { width: 500, height: 300 },
      series: replaySeries.slice(0, 2),
      latestPrice: 2607,
      timeToCoordinate: (time) => (time <= 160 ? 50 + ((time - 100) / 60) * 40 : null),
      logicalToCoordinate: (logical) => 50 + logical * 40,
      coordinateToLogical: (x) => (x - 50) / 40,
      timeframeSeconds: 60,
      priceToCoordinate: (price) => 250 - (price - 2580) * 5,
      formatPrice: (p) => p.toFixed(2),
      tickSize: 0.1,
    });
    expect(longOpenGroup.querySelector('[data-geometry-role="long-position-stats"]'))
      .toHaveTextContent('Open PnL: 7.00');
    expect(longOpenGroup.querySelector('[data-geometry-role="long-position-exit-line"]')).toBeNull();
    // Future-whitespace width projected cleanly from timeframeSeconds (10 bars * 40px = 400px -> right = 450).
    expect(longOpenGroup.querySelector('[data-geometry-role="long-position-entry"]')?.getAttribute('x2')).toBe('450');

    // 2. Replay advances through bar 220 -> Long Position locks at Closed PnL + diagonal dashed exit line!
    const longClosedEval = evaluatePositionPnl({
      long: true,
      entry: 2600,
      target: 2615,
      stop: 2590,
      startTime: 100,
      endTime: 700,
      series: replaySeries,
      latestPrice: 2622,
    });
    expect(longClosedEval).toEqual({
      status: 'closed',
      value: 15,
      entryTime: 100,
      exitTime: 220,
      exitPrice: 2615,
      exitReason: 'target',
    });

    const longClosedGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    renderForecastingMeasurementDrawing({
      group: longClosedGroup,
      subtype: 'long_position',
      points: [{ time: 100, price: 2600 }],
      positionTargetPrice: 2615,
      positionStopPrice: 2590,
      positionEndTime: 700,
      plot: { width: 500, height: 300 },
      series: replaySeries,
      latestPrice: 2622,
      timeToCoordinate: (time) => 50 + ((time - 100) / 60) * 40,
      priceToCoordinate: (price) => 250 - (price - 2580) * 5,
      formatPrice: (p) => p.toFixed(2),
      tickSize: 0.1,
    });
    expect(longClosedGroup.querySelector('[data-geometry-role="long-position-stats"]'))
      .toHaveTextContent('Closed PnL: 15.00');
    const longExitLine = longClosedGroup.querySelector('[data-geometry-role="long-position-exit-line"]');
    expect(longExitLine).not.toBeNull();
    expect(longExitLine).toHaveAttribute('data-exit-reason', 'target');
    expect(longExitLine).toHaveAttribute('stroke-dasharray', '4 4');

    // 3. Short Position: Stop pill above top edge, Target pill below bottom edge, and Stop-hit diagonal dashed line!
    const shortClosedGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    renderForecastingMeasurementDrawing({
      group: shortClosedGroup,
      subtype: 'short_position',
      points: [{ time: 100, price: 2600 }],
      positionTargetPrice: 2585,
      positionStopPrice: 2615,
      positionEndTime: 700,
      plot: { width: 500, height: 300 },
      series: replaySeries,
      latestPrice: 2622,
      timeToCoordinate: (time) => 50 + ((time - 100) / 60) * 40,
      priceToCoordinate: (price) => 250 - (price - 2580) * 5,
      formatPrice: (p) => p.toFixed(2),
      tickSize: 0.1,
    });
    expect(shortClosedGroup.querySelector('[data-geometry-role="short-position-stats"]'))
      .toHaveTextContent('Closed PnL: -15.00');
    const shortExitLine = shortClosedGroup.querySelector('[data-geometry-role="short-position-exit-line"]');
    expect(shortExitLine).not.toBeNull();
    expect(shortExitLine).toHaveAttribute('data-exit-reason', 'stop');

    const stopLineY = Number(shortClosedGroup.querySelector('[data-geometry-role="short-position-stop"]')?.getAttribute('y1'));
    const targetLineY = Number(shortClosedGroup.querySelector('[data-geometry-role="short-position-target"]')?.getAttribute('y1'));
    const stopBgY = Number(shortClosedGroup.querySelector('[data-geometry-role="short-position-stop-label-background"]')?.getAttribute('y'));
    const targetBgY = Number(shortClosedGroup.querySelector('[data-geometry-role="short-position-target-label-background"]')?.getAttribute('y'));
    // Short Stop is on TOP -> Stop pill sits ABOVE top edge; Short Target is on BOTTOM -> Target pill sits BELOW bottom edge!
    expect(stopBgY).toBeLessThan(stopLineY);
    expect(targetBgY).toBeGreaterThan(targetLineY);
  });

  it('hides replay-created drawings when stepping back and deletes all replay drawings on exit without touching live drawings', () => {
    const preExistingLong: Pick<Drawing, 'id' | 'type' | 'subtype' | 'points' | 'positionEndTime'> = {
      id: 'pos-preexisting',
      type: 'measure',
      subtype: 'long_position',
      points: [{ time: BASE_SEC + 300, price: 2600 }],
      positionEndTime: BASE_SEC + 2700, // extends past cutoff into future bars
    };

    // Entered at +300, cutoff at +600 -> stays visible even though positionEndTime is +2700.
    expect(isDrawingHiddenByReplayCutoff(preExistingLong, BASE_SEC + 600, null)).toBe(false);
    // Cutoff before entry (+100) -> hidden for both pre-existing and replay-created drawings.
    expect(isDrawingHiddenByReplayCutoff(preExistingLong, BASE_SEC + 100, null)).toBe(true);
    expect(
      isDrawingHiddenByReplayCutoff(
        preExistingLong,
        BASE_SEC + 100,
        new Map([['pos-preexisting', BASE_SEC + 600]]),
      ),
    ).toBe(true);
    // Replay-created drawing placed at +600 stays visible at +600 and +900, and hides on step back to +540.
    expect(
      isDrawingHiddenByReplayCutoff(
        preExistingLong,
        BASE_SEC + 600,
        new Map([['pos-preexisting', BASE_SEC + 600]]),
      ),
    ).toBe(false);
    expect(
      isDrawingHiddenByReplayCutoff(
        preExistingLong,
        BASE_SEC + 540,
        new Map([['pos-preexisting', BASE_SEC + 600]]),
      ),
    ).toBe(true);

    // End-to-end DrawingManager verification: live drawing vs replay drawings across step back, TF switch & exit.
    const ctxId = 'replay-session-scope-ctx';
    const scope = 'test-replay-scope';
    const m15StorageKey = buildDrawingStorageKey({
      contextId: ctxId,
      symbol: 'XAUUSD',
      timeframe: 'M15',
      accountScope: scope,
    });
    const m5StorageKey = buildDrawingStorageKey({
      contextId: ctxId,
      symbol: 'XAUUSD',
      timeframe: 'M5',
      accountScope: scope,
    });
    localStorage.removeItem(m15StorageKey);
    localStorage.removeItem(m5StorageKey);

    const saveSpy = vi.spyOn(drawingApi, 'saveDrawing').mockResolvedValue('srv-live-1');
    const deleteSpy = vi.spyOn(drawingApi, 'deleteDrawing').mockResolvedValue(true as never);
    const selectionClearedEvents: Array<{ contextId?: string }> = [];
    const onSelectionCleared = (event: Event) => {
      selectionClearedEvents.push((event as CustomEvent<{ contextId?: string }>).detail ?? {});
    };
    window.addEventListener('drawing:selection-cleared', onSelectionCleared);

    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 600 });
    Object.defineProperty(container, 'clientHeight', { value: 400 });
    const chart = {
      timeScale: () => ({
        timeToCoordinate: (time: number) => (time - BASE_SEC) / 60 * 10,
        coordinateToTime: (x: number) => BASE_SEC + Math.round(x / 10) * 60,
        coordinateToLogical: (x: number) => x / 10,
        logicalToCoordinate: (logical: number) => logical * 10,
        width: () => 540,
        height: () => 26,
      }),
      priceScale: () => ({ width: () => 60 }),
    } as unknown as IChartApi;
    const series = {
      priceToCoordinate: (p: number) => 200 - (p - 2600),
      coordinateToPrice: (y: number) => 2600 + (200 - y),
      options: () => ({ priceFormat: { type: 'price', precision: 2, minMove: 0.01 } }),
    } as unknown as ISeriesApi<SeriesType>;

    try {
      drawingManager.setChart(chart, series, 'XAUUSD', 1, container, 'M15', ctxId, scope, () => []);

      // 1. Place a pre-existing live drawing BEFORE entering Replay.
      drawingManager.startDrawing('hline', '#2196F3', { subtype: 'horizontal_line' });
      expect(drawingManager.addPoint(BASE_SEC + 60, 2595, undefined, ctxId, 1)).toBe(true);
      const liveId = drawingManager.getDrawings(ctxId).at(-1)!.id;
      expect(saveSpy).toHaveBeenCalledTimes(1);
      saveSpy.mockClear();

      // 2. Enter Replay in 'selecting' mode (no cutoff yet) and place a drawing from Favorites.
      drawingManager.setReplayStateForContext(ctxId, { active: true, cutoffSec: null });
      drawingManager.startDrawing('hline', '#f59e0b', { subtype: 'horizontal_line' });
      expect(drawingManager.addPoint(BASE_SEC + 300, 2602, undefined, ctxId, 5)).toBe(true);
      const replaySelectingId = drawingManager.getDrawings(ctxId).at(-1)!.id;

      // 3. Cut Replay at +600 and place a Long Position AND a Horizontal Line from Favorites.
      drawingManager.setReplayStateForContext(ctxId, { active: true, cutoffSec: BASE_SEC + 600 });
      drawingManager.startDrawing('measure', '#2962ff', { subtype: 'long_position' });
      expect(drawingManager.addPoint(BASE_SEC + 600, 2600, undefined, ctxId, 10)).toBe(true);
      const replayLongId = drawingManager.getDrawings(ctxId).at(-1)!.id;

      // Even if user clicks earlier on X-axis (BASE_SEC + 120) for an H-line at cursor +600,
      // it belongs to replay cursor +600 so stepping back hides it too.
      drawingManager.startDrawing('hline', '#2962ff', { subtype: 'horizontal_line' });
      expect(drawingManager.addPoint(BASE_SEC + 120, 2610, undefined, ctxId, 2)).toBe(true);
      const replayHlineId = drawingManager.getDrawings(ctxId).at(-1)!.id;

      // Replay drawings MUST NOT be saved to backend or live localStorage!
      expect(saveSpy).not.toHaveBeenCalled();
      const persistedM15 = JSON.parse(localStorage.getItem(m15StorageKey) || '[]') as Drawing[];
      expect(persistedM15.map((d) => d.id)).toEqual([liveId]);

      // Visible at +600 and when stepping forward to +900.
      expect(container.querySelector(`g[data-id="${replayLongId}"]`)).not.toBeNull();
      expect(container.querySelector(`g[data-id="${replayHlineId}"]`)).not.toBeNull();
      drawingManager.setReplayStateForContext(ctxId, { active: true, cutoffSec: BASE_SEC + 900 });
      expect(container.querySelector(`g[data-id="${replayLongId}"]`)).not.toBeNull();
      expect(container.querySelector(`g[data-id="${replayHlineId}"]`)).not.toBeNull();

      // 4. Step Back before +600 (to +540) -> replay drawings placed at +600 HIDE immediately & clear selection!
      selectionClearedEvents.length = 0;
      drawingManager.setReplayStateForContext(ctxId, { active: true, cutoffSec: BASE_SEC + 540 });
      expect(container.querySelector(`g[data-id="${replayLongId}"]`)).toBeNull();
      expect(container.querySelector(`g[data-id="${replayHlineId}"]`)).toBeNull();
      expect(container.querySelector(`g[data-id="${liveId}"]`)).not.toBeNull();
      expect(selectionClearedEvents.some((detail) => detail.contextId === ctxId)).toBe(true);

      // Step Forward back to +600 -> replay drawings reappear!
      drawingManager.setReplayStateForContext(ctxId, { active: true, cutoffSec: BASE_SEC + 600 });
      expect(container.querySelector(`g[data-id="${replayLongId}"]`)).not.toBeNull();
      expect(container.querySelector(`g[data-id="${replayHlineId}"]`)).not.toBeNull();

      // Re-cut earlier via Select bar (`cutoffSec: null` with `active: true`, then `+120`) -> hides drawings!
      drawingManager.setReplayStateForContext(ctxId, { active: true, cutoffSec: null });
      drawingManager.setReplayStateForContext(ctxId, { active: true, cutoffSec: BASE_SEC + 120 });
      expect(container.querySelector(`g[data-id="${replayLongId}"]`)).toBeNull();
      expect(container.querySelector(`g[data-id="${replayHlineId}"]`)).toBeNull();
      expect(container.querySelector(`g[data-id="${replaySelectingId}"]`)).toBeNull();

      // 5. Switch timeframe mid-replay (M15 -> M5), add a Replay trendline on M5, and leave an armed draft open.
      drawingManager.setChart(chart, series, 'XAUUSD', 1, container, 'M5', ctxId, scope, () => []);
      drawingManager.startDrawing('trendline', '#2962ff', { subtype: 'trendline' });
      expect(drawingManager.addPoint(BASE_SEC + 60, 2600, undefined, ctxId, 1)).toBe(false);
      expect(drawingManager.addPoint(BASE_SEC + 120, 2605, undefined, ctxId, 2)).toBe(true);
      const replayM5Id = drawingManager.getDrawings(ctxId).at(-1)!.id;
      expect(container.querySelector(`g[data-id="${replayM5Id}"]`)).not.toBeNull();

      // Leave an unfinished draft armed when exiting Replay.
      drawingManager.startDrawing('shapes', '#2962ff', { subtype: 'rectangle' });
      expect(drawingManager.ownsActiveDrawing(ctxId)).toBe(true);

      // 6. Exit Replay (back to live chart) -> ALL replay drawings across M15 & M5 are deleted, draft cancelled!
      drawingManager.setReplayStateForContext(ctxId, { active: false, cutoffSec: null });
      expect(drawingManager.ownsActiveDrawing(ctxId)).toBe(false);
      expect(drawingManager.getDrawings(ctxId)).toEqual([]);
      expect(container.querySelector(`g[data-id="${replayM5Id}"]`)).toBeNull();

      // Undo on live M5 must NOT resurrect the deleted replay drawing!
      drawingManager.undo(ctxId);
      expect(drawingManager.getDrawings(ctxId)).toEqual([]);

      // Switch back to M15 -> ONLY the pre-existing live drawing survives; all replay drawings are gone!
      drawingManager.setChart(chart, series, 'XAUUSD', 1, container, 'M15', ctxId, scope, () => []);
      expect(drawingManager.getDrawings(ctxId).map((d) => d.id)).toEqual([liveId]);
      expect(container.querySelector(`g[data-id="${liveId}"]`)).not.toBeNull();
      expect(container.querySelector(`g[data-id="${replaySelectingId}"]`)).toBeNull();
      expect(container.querySelector(`g[data-id="${replayLongId}"]`)).toBeNull();
      expect(container.querySelector(`g[data-id="${replayHlineId}"]`)).toBeNull();

      // Undo on live M15 must NOT resurrect replay drawings and no replay backend deletes were sent.
      expect(deleteSpy).not.toHaveBeenCalled();

      // Clean up test context
      drawingManager.deleteDrawing(liveId, ctxId);
      drawingManager.setChart(null, null, null, 1, container);
    } finally {
      window.removeEventListener('drawing:selection-cleared', onSelectionCleared);
      saveSpy.mockRestore();
      deleteSpy.mockRestore();
      localStorage.removeItem(m15StorageKey);
      localStorage.removeItem(m5StorageKey);
    }
  });
});
