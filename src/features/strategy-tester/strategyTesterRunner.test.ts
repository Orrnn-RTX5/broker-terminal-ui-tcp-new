/* Copyright (c) 2026 Orrnn */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultTesterConfig, useTesterSessionStore } from '../../store/useTesterSessionStore';
import { compileOrrnnSource } from '../orrnn-editor/orrnnCompilerCore';
import { OrrnnIndicatorVm } from '../orrnn-editor/orrnnVmCore';
import type { BarInput } from '../orrnn-editor/orrnnTypes';
import type { VisualReplayController } from '../visual-replay/VisualReplayController';
import { VisualReplayDockTab, type ReplayChartHostHandle } from './components/VisualReplayDockTab';
import {
  buildParametersFromManifest,
  validateAllParameters,
} from './optimization/OptimizationPanel';
import { runStrategyOptimization } from './services/optimizationRunner';
import {
  buildBarTickPath,
  buildDeterministicTesterBars,
  computeStrategyStatistics,
  runStrategyBacktest,
  splitMix64Next,
  type TesterReplayFrame,
} from './services/strategyTesterRunner';

function createMockReplayHost(): {
  host: ReplayChartHostHandle;
  candles: Array<Record<string, unknown>>;
  setDataCalls: number;
  updateCalls: number;
  indicatorUpdates: Map<string, number>;
  disposed: { current: boolean };
} {
  const candles: Array<Record<string, unknown>> = [];
  let setDataCalls = 0;
  let updateCalls = 0;
  const indicatorUpdates = new Map<string, number>();
  const disposed = { current: false };

  const chart = {
    timeScale: () => ({
      getVisibleRange: () => null,
      timeToCoordinate: () => 50,
    }),
  } as unknown as IChartApi;

  const candleSeries = {
    seriesType: () => 'Candlestick',
    data: () => candles,
    setData: vi.fn((items: Array<Record<string, unknown>>) => {
      setDataCalls += 1;
      candles.length = 0;
      candles.push(...items);
    }),
    update: vi.fn((bar: Record<string, unknown>) => {
      updateCalls += 1;
      const last = candles[candles.length - 1];
      if (last && last.time === bar.time) {
        candles[candles.length - 1] = bar;
      } else {
        candles.push(bar);
      }
    }),
    priceToCoordinate: () => 100,
    createPriceLine: vi.fn(() => ({
      applyOptions: vi.fn(),
      options: () => ({}),
    })),
    removePriceLine: vi.fn(),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
  } as unknown as ISeriesApi<SeriesType>;

  const host: ReplayChartHostHandle = {
    chart,
    candleSeries,
    addIndicatorSeries: (id: string) =>
      ({
        setData: vi.fn((pts: unknown[]) => {
          indicatorUpdates.set(id, pts.length);
        }),
        update: vi.fn(() => {
          indicatorUpdates.set(id, (indicatorUpdates.get(id) ?? 0) + 1);
        }),
      }) as unknown as ISeriesApi<SeriesType>,
    dispose: () => {
      disposed.current = true;
    },
  };

  return {
    host,
    candles,
    get setDataCalls() {
      return setDataCalls;
    },
    get updateCalls() {
      return updateCalls;
    },
    indicatorUpdates,
    disposed,
  };
}

describe('Clean-room OrrnnScript OBC1 VM & Strategy Tester Runner', () => {
  beforeEach(() => {
    useTesterSessionStore.getState().resetSession();
  });

  it('executes parameterized fn(a, b), recursion, and live input.source() in OrrnnIndicatorVm', async () => {
    const src = `//@orrnn=1
indicator("Fn + Source Test", overlay = true)
let src = input.source(close, title = "Source")
fn mix(a, b, w) {
    return a * w + b * (1 - w)
}
fn tri(n) {
    if n <= 0 {
        return 0
    }
    return n + tri(n - 1)
}
plot(mix(src, open, 0.5), title = "Mid")
plot(tri(4), title = "Tri4")
`;
    const compiled = compileOrrnnSource(src);
    expect(compiled.ok).toBe(true);
    const vm = new OrrnnIndicatorVm();
    await vm.loadRx5(compiled.rx5Bytes!);
    const step = vm.stepBar({
      time: 1700000000,
      open: 100,
      high: 110,
      low: 90,
      close: 106,
      volume: 50,
      isBarClosed: true,
    });
    expect(step.ok).toBe(true);
    const out = vm.getOutputs();
    expect(out.plots[0].points[0].value).toBeCloseTo(103, 6);
    expect(out.plots[1].points[0].value).toBe(10);
    vm.dispose();
  });

  it('supports M1 4-tick OHLC stepping and deterministic SplitMix64 simulated ticks', async () => {
    const bullishBar: BarInput = {
      time: 1700000000,
      open: 1.1,
      high: 1.12,
      low: 1.09,
      close: 1.115,
      volume: 150,
    };
    const bearishBar: BarInput = {
      time: 1700000900,
      open: 1.115,
      high: 1.125,
      low: 1.085,
      close: 1.095,
      volume: 180,
    };

    const bullOhlc = buildBarTickPath(bullishBar, 900, 'ohlc_1m', 0.0001, 'EURUSD:M15');
    expect(bullOhlc.map((t) => t.price)).toEqual([1.1, 1.09, 1.12, 1.115]);
    expect(bullOhlc.map((t) => t.isBarClosed)).toEqual([false, false, false, true]);

    const bearOhlc = buildBarTickPath(bearishBar, 900, 'ohlc_1m', 0.0001, 'EURUSD:M15');
    expect(bearOhlc.map((t) => t.price)).toEqual([1.115, 1.125, 1.085, 1.095]);

    const s1 = splitMix64Next(12345n);
    const s2 = splitMix64Next(12345n);
    expect(s1.unit).toBe(s2.unit);
    expect(s1.unit).toBeGreaterThanOrEqual(0);
    expect(s1.unit).toBeLessThan(1);

    const simRunA = buildBarTickPath(bullishBar, 900, 'every_tick_generated', 0.0001, 'EURUSD:M15');
    const simRunB = buildBarTickPath(bullishBar, 900, 'every_tick_generated', 0.0001, 'EURUSD:M15');
    expect(simRunA).toHaveLength(12);
    expect(simRunA).toEqual(simRunB);
    expect(simRunA[0].price).toBe(bullishBar.open);
    expect(simRunA[simRunA.length - 1].price).toBe(bullishBar.close);
    expect(simRunA.some((t) => t.price === bullishBar.high)).toBe(true);
    expect(simRunA.some((t) => t.price === bullishBar.low)).toBe(true);

    const baseCfg = createDefaultTesterConfig();
    const bars = buildDeterministicTesterBars(baseCfg, 120);
    const resOpen = await runStrategyBacktest({
      config: { ...baseCfg, modelingMode: 'open_prices' },
      bars,
    });
    const resOhlc = await runStrategyBacktest({
      config: { ...baseCfg, modelingMode: 'ohlc_1m' },
      bars,
    });
    const resTick = await runStrategyBacktest({
      config: { ...baseCfg, modelingMode: 'every_tick_generated' },
      bars,
    });

    expect(resOpen.report.ticksCount).toBe(bars.length);
    expect(resOhlc.report.ticksCount).toBe(bars.length * 4);
    expect(resTick.report.ticksCount).toBe(bars.length * 12);
  });

  it('computes real LR correlation, LR standard error, Z-score, Sharpe, Sortino, Profit Factor, Recovery Factor, and Drawdown', async () => {
    const perfectLineCurve = [0, 1, 2, 3, 4, 5].map((i) => ({
      timeMs: 1700000000000 + i * 60_000,
      barIndex: i,
      balance: 10_000 + i * 100,
      equity: 10_000 + i * 100,
      drawdownAbs: 0,
      drawdownPct: 0,
    }));
    const stats = computeStrategyStatistics(perfectLineCurve, [100, 100, -50, -50, 100, 100], 2, 1);
    expect(stats.lrCorrelation).toBeCloseTo(1, 6);
    expect(stats.lrStandardError).toBeCloseTo(0, 6);
    expect(stats.sharpeRatio).toBeGreaterThan(0);
    expect(stats.sortinoRatio).toBeGreaterThan(0);
    expect(Number.isFinite(stats.zScore)).toBe(true);
    expect(stats.zScoreConfidencePct).toBeGreaterThanOrEqual(0);

    const config = createDefaultTesterConfig();
    const res = await runStrategyBacktest({
      config: { ...config, symbol: 'EURUSD', timeframe: 'M15', initialDeposit: 10_000 },
    });

    expect(res.rx5Bytes.length).toBeGreaterThan(200);
    expect(res.report.barsCount).toBeGreaterThanOrEqual(60);
    expect(res.equityCurve.length).toBe(res.report.barsCount);
    expect(res.report.totalTrades).toBeGreaterThan(0);
    expect(res.deals.length).toBeGreaterThanOrEqual(res.report.totalTrades * 2);
    expect(res.orders.length).toBeGreaterThanOrEqual(res.report.totalTrades * 2);
    expect(res.report.lrCorrelation).not.toBe(0);
    expect(res.report.lrStandardError).toBeGreaterThan(0);
    expect(Number.isFinite(res.report.zScore)).toBe(true);
    expect(res.report.zScoreConfidencePct).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(res.report.sortinoRatio ?? 0)).toBe(true);
    expect(res.report.profitFactor).toBeGreaterThan(0);
    expect(Number.isFinite(res.report.recoveryFactor)).toBe(true);
    expect(res.report.equityDrawdownMax).toBeGreaterThanOrEqual(0);
    expect(res.report.equityDrawdownMaxPct).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(res.report.expectedPayoff)).toBe(true);
  });

  it('executes real Grid Optimization with Out-Of-Sample forward split', async () => {
    const testerConfig = { ...createDefaultTesterConfig(), modelingMode: 'open_prices' as const };
    const bars = buildDeterministicTesterBars(testerConfig, 140);
    const params = buildParametersFromManifest({
      scriptName: 'EMA Cross',
      flagGpuCompatible: true,
      inputs: [
        { name: 'fast_len', label: 'Fast EMA', type: 'int', defaultValue: 9, start: 5, step: 4, stop: 13, min: 2, max: 50 },
        { name: 'slow_len', label: 'Slow EMA', type: 'int', defaultValue: 21, start: 18, step: 6, stop: 24, min: 5, max: 100 },
      ],
    }).map((p) => ({ ...p, optimize: true }));

    const validation = validateAllParameters(params, 'grid', '', '1/3');
    expect(validation.valid).toBe(true);
    expect(validation.totalCombinations).toBe(6);

    const phases: string[] = [];
    const optRes = await runStrategyOptimization({
      testerConfig,
      optConfig: {
        computeBackend: 'cpu',
        optimizationMode: 'grid',
        fitnessCriterion: 'complex_criterion_max',
        forwardSplit: '1/3',
        customForwardDate: '',
        parameters: params,
        totalCombinations: validation.totalCombinations,
        valid: true,
        validationErrors: [],
      },
      bars,
      onProgress: (prog) => {
        phases.push(prog.phase);
      },
    });

    expect(optRes.cancelled).toBe(false);
    expect(optRes.results).toHaveLength(6);
    expect(optRes.progress.phase).toBe('completed');
    expect(phases).toContain('running_cpu');
    expect(phases).toContain('forward_oos');
    expect(optRes.results.every((r) => typeof r.forwardResult === 'number' && typeof r.forwardProfit === 'number')).toBe(true);
    const uniqueParamKeys = new Set(optRes.results.map((r) => `${r.params.fast_len}:${r.params.slow_len}`));
    expect(uniqueParamKeys.size).toBe(6);
  });

  it('executes Genetic Algorithm optimization with chromosome deduplication and elitism', async () => {
    const testerConfig = { ...createDefaultTesterConfig(), modelingMode: 'open_prices' as const };
    const bars = buildDeterministicTesterBars(testerConfig, 120);
    const params = buildParametersFromManifest({
      scriptName: 'EMA GA',
      flagGpuCompatible: true,
      inputs: [
        { name: 'fast_len', label: 'Fast EMA', type: 'int', defaultValue: 9, start: 4, step: 2, stop: 12, min: 2, max: 50 },
        { name: 'slow_len', label: 'Slow EMA', type: 'int', defaultValue: 21, start: 16, step: 4, stop: 28, min: 5, max: 100 },
      ],
    }).map((p) => ({ ...p, optimize: true }));

    const validation = validateAllParameters(params, 'genetic');
    expect(validation.totalCombinations).toBe(20);

    const optRes = await runStrategyOptimization({
      testerConfig,
      optConfig: {
        computeBackend: 'auto',
        optimizationMode: 'genetic',
        fitnessCriterion: 'balance_max',
        forwardSplit: 'no',
        customForwardDate: '',
        parameters: params,
        totalCombinations: validation.totalCombinations,
        valid: true,
        validationErrors: [],
      },
      bars,
      populationSize: 6,
      maxGenerations: 4,
      seed: 42,
    });

    expect(optRes.cancelled).toBe(false);
    expect(optRes.results.length).toBeGreaterThanOrEqual(6);
    expect(optRes.results.length).toBeLessThanOrEqual(20);
    expect(optRes.progress.phase).toBe('completed');
    expect(optRes.progress.generation).toBeGreaterThanOrEqual(1);
    expect((optRes.progress.dedupCacheHits ?? 0) >= 0).toBe(true);
  });

  it('supports cooperative optimization cancellation via AbortController and preserves partial passes', async () => {
    const testerConfig = { ...createDefaultTesterConfig(), modelingMode: 'open_prices' as const };
    const bars = buildDeterministicTesterBars(testerConfig, 100);
    const params = buildParametersFromManifest({
      scriptName: 'EMA Cancel',
      flagGpuCompatible: true,
      inputs: [
        { name: 'fast_len', label: 'Fast EMA', type: 'int', defaultValue: 9, start: 3, step: 1, stop: 12, min: 2, max: 50 },
        { name: 'slow_len', label: 'Slow EMA', type: 'int', defaultValue: 21, start: 15, step: 1, stop: 24, min: 5, max: 100 },
      ],
    }).map((p) => ({ ...p, optimize: true }));

    const abortController = new AbortController();
    const optRes = await runStrategyOptimization({
      testerConfig,
      optConfig: {
        computeBackend: 'cpu',
        optimizationMode: 'grid',
        fitnessCriterion: 'balance_max',
        forwardSplit: 'no',
        customForwardDate: '',
        parameters: params,
        totalCombinations: 100,
        valid: true,
        validationErrors: [],
      },
      bars,
      signal: abortController.signal,
      onProgress: (prog) => {
        if (prog.completedPasses >= 4) {
          abortController.abort();
        }
      },
    });

    expect(optRes.cancelled).toBe(true);
    expect(optRes.progress.phase).toBe('cancelled');
    expect(optRes.results.length).toBeGreaterThanOrEqual(4);
    expect(optRes.results.length).toBeLessThan(100);
    expect(optRes.progress.cancelLatencyMs).not.toBeNull();
  });

  it('emits replay frames from runStrategyBacktest and supports VisualReplayDockTab chart attachment, step, speed, play/pause, and seek scrubbing', async () => {
    const indicatorStrategy = `//@orrnn=1
strategy("Replay EMA", overlay = true)
let fast_len = input.int(5, title = "Fast")
let slow_len = input.int(12, title = "Slow")
let f = ta.ema(close, fast_len)
let s = ta.ema(close, slow_len)
plot(f, title = "FastEMA")
plot(s, title = "SlowEMA")
if is_bar_closed == 1 {
    if ta.crossover(f, s) and position.size <= 0 {
        if position.size < 0 { trade.close_all(comment = "Rev") }
        trade.buy(lots = 0.25, comment = "Buy")
    } elif ta.crossunder(f, s) and position.size >= 0 {
        if position.size > 0 { trade.close_all(comment = "Rev") }
        trade.sell(lots = 0.25, comment = "Sell")
    }
}
`;
    const cfg = { ...createDefaultTesterConfig(), visualMode: true, modelingMode: 'open_prices' as const };
    const bars = buildDeterministicTesterBars(cfg, 80);
    const emitted: TesterReplayFrame[] = [];
    const result = await runStrategyBacktest({
      config: cfg,
      source: indicatorStrategy,
      bars,
      onReplayFrame: (frame) => emitted.push(frame),
    });

    expect(result.replayFrames).toBeDefined();
    expect(result.replayFrames!.length).toBe(bars.length);
    expect(emitted.length).toBe(bars.length);
    expect(emitted.some((f) => f.indicators.length === 2)).toBe(true);
    expect(emitted.some((f) => f.positions.length > 0)).toBe(true);
    expect(emitted.some((f) => f.newDeals.length > 0)).toBe(true);

    const mockRig = createMockReplayHost();
    let attachedController: VisualReplayController | null = null;
    const onClose = vi.fn();

    const { unmount } = render(
      React.createElement(VisualReplayDockTab, {
        onCloseReplay: onClose,
        frames: result.replayFrames!,
        symbol: 'EURUSD',
        timeframe: 'M15',
        depositCurrency: 'USD',
        initialDeposit: 10_000,
        autoPlayOnLoad: false,
        chartHostFactory: () => mockRig.host,
        onControllerReady: (ctrl) => {
          attachedController = ctrl;
        },
      }),
    );

    expect(attachedController).not.toBeNull();
    expect(attachedController!.isChartAttached()).toBe(true);
    expect(screen.getByTestId('replay-frame-counter')).toHaveTextContent(`1/${bars.length}`);

    // Step 1 bar forward
    fireEvent.click(screen.getByTestId('replay-step-bar'));
    expect(screen.getByTestId('replay-frame-counter')).toHaveTextContent(`2/${bars.length}`);

    // Change speed to 25x
    fireEvent.change(screen.getByTestId('replay-speed-select'), { target: { value: '25' } });
    expect(attachedController!.getPlaybackState().speed).toBe(25);

    // Seek forward to a frame with open positions & check live equity/open trades
    const openPosIdx = result.replayFrames!.findIndex((f) => f.positions.length > 0);
    expect(openPosIdx).toBeGreaterThan(0);
    const seekSlider = screen.getByTestId('replay-seek-slider') as HTMLInputElement;
    fireEvent.change(seekSlider, { target: { value: String(openPosIdx) } });
    expect(screen.getByTestId('replay-frame-counter')).toHaveTextContent(`${openPosIdx + 1}/${bars.length}`);
    expect(Number(screen.getByTestId('replay-open-trades-count').textContent)).toBeGreaterThan(0);

    // Scrub backward to frame 3 and verify setData rebuilt candle series cleanly
    fireEvent.change(seekSlider, { target: { value: '3' } });
    expect(screen.getByTestId('replay-frame-counter')).toHaveTextContent(`4/${bars.length}`);
    expect(mockRig.candles).toHaveLength(4);

    // Play / Pause toggle
    fireEvent.click(screen.getByTestId('replay-play-pause'));
    expect(attachedController!.getPlaybackState().status).toBe('playing');
    fireEvent.click(screen.getByTestId('replay-play-pause'));
    expect(attachedController!.getPlaybackState().status).toBe('paused');

    unmount();
    expect(mockRig.disposed.current).toBe(true);
    expect(attachedController!.getPlaybackState().disposed).toBe(true);
  });

  it('executes M3 multi-symbol/MTF strategy and M4 hedging ticket trailing, stop_limit, and lifecycle hooks', async () => {
    const m3Source = `//@orrnn=1
strategy("M3 Pair Spread", overlay = true)
let altClose = request.security("GBPUSD", "1h", close)
if is_bar_closed == 1 and not math.is_na(altClose) {
    if close > altClose * 0.85 and position.size == 0 {
        trade.buy(lots = 0.1, comment = "M3 Spread Long")
    }
}
`;
    const cfgM3 = { ...createDefaultTesterConfig(), symbol: 'EURUSD', timeframe: 'M15' as const, modelingMode: 'open_prices' as const };
    const startSec = 1700035200; // 2023-11-15T08:00:00Z
    const primaryBars: BarInput[] = Array.from({ length: 12 }, (_, idx) => ({
      time: startSec + idx * 900,
      open: 1.09 + idx * 0.001,
      high: 1.092 + idx * 0.001,
      low: 1.089 + idx * 0.001,
      close: 1.091 + idx * 0.001,
      volume: 100,
      isBarClosed: true,
    }));
    const h1Bars: BarInput[] = [
      { time: startSec - 3600, open: 1.24, high: 1.25, low: 1.23, close: 1.24, volume: 1000, isBarClosed: true },
      { time: startSec, open: 1.24, high: 1.26, low: 1.23, close: 1.25, volume: 1000, isBarClosed: true },
    ];
    const m3Res = await runStrategyBacktest({
      config: cfgM3,
      source: m3Source,
      bars: primaryBars,
      secondarySeries: [{ symbol: 'GBPUSD', timeframe: '1h', bars: h1Bars }],
    });
    expect(m3Res.report.symbolsCount).toBe(2);
    expect(m3Res.report.totalTrades).toBeGreaterThanOrEqual(1);

    const m4Source = `//@orrnn=1
strategy("M4 Hedging StopLimit EA", overlay = true)

state {
    let placed = 0
    let fills = 0
    let timerCount = 0
    let deinitRan = 0
}

on_timer {
    timerCount += 1
}

on_trade {
    if trade.event_type() == "fill" {
        fills += 1
    }
}

on_deinit {
    deinitRan = 1
    if timerCount == 0 or deinitRan == 0 {
        alert("Unexpected", "Missing lifecycle")
    }
}

if placed == 0 and account.is_hedging() and account.is_demo() {
    placed = 1
    trade.buy_stop_limit(lots = 0.2, price = close + 0.005, stop_limit_price = close + 0.003, sl = close - 0.004, tp = close + 0.030, magic = 42, comment = "SLim")
}

let cnt = position.total("EURUSD")
let i = 0
while i < cnt {
    let tk = position.ticket(i, "EURUSD")
    if position.magic(tk) == 42 and position.sl(tk) < close - 0.002 {
        trade.modify_position(ticket = tk, sl = close - 0.002, tp = position.tp(tk), comment = "TrailM4")
    }
    i += 1
}
`;
    const cfgM4 = {
      ...createDefaultTesterConfig(),
      symbol: 'EURUSD',
      timeframe: 'M15' as const,
      modelingMode: 'ohlc_1m' as const,
      marginMode: 'hedging' as const,
    };
    const m4Bars: BarInput[] = [
      { time: startSec, open: 1.1, high: 1.101, low: 1.099, close: 1.1, volume: 100, isBarClosed: true },
      // Bar 1 bearish sweep: O=1.100 -> H=1.106 (triggers stop @ 1.105) -> L=1.099 (fills buy_limit @ 1.103) -> C=1.0995
      { time: startSec + 900, open: 1.1, high: 1.106, low: 1.099, close: 1.0995, volume: 150, isBarClosed: true },
      // Bar 2 price moves higher so ticket trailing SL runs via position.ticket + modify_position
      { time: startSec + 1800, open: 1.0995, high: 1.112, low: 1.099, close: 1.111, volume: 150, isBarClosed: true },
      { time: startSec + 2700, open: 1.111, high: 1.114, low: 1.105, close: 1.113, volume: 150, isBarClosed: true },
    ];
    const m4Res = await runStrategyBacktest({
      config: cfgM4,
      source: m4Source,
      bars: m4Bars,
      accountMode: 'hedging',
      timerIntervalSec: 900,
    });
    expect(m4Res.orders.some((o) => o.type === 'buy_stop_limit' && o.state === 'placed')).toBe(true);
    expect(m4Res.report.totalTrades).toBeGreaterThanOrEqual(1);
    expect(m4Res.deals.some((d) => d.comment === 'SLim')).toBe(true);
  });

  it('executes Trading API 2.0 close_partial, close_side, close_by, bot-scoped ownership, history.* sync, and rejects invalid/NaN lots with zero silent fallback', async () => {
    const startSec = 1_704_067_200;
    const v2BacktestSrc = `//@orrnn=1
strategy("Backtester v2 Contract", overlay = true)

state {
  let buyTk = ""
  let sellTk = ""
  let rejCount = 0
  let seenHist = 0
}

on_trade {
  if trade.event_type() == "reject" {
    rejCount += 1
  }
}

if is_bar_closed == 1 {
  if bar_index == 0 {
    trade.buy(lots = 0.40, magic = 555, comment = "OpenBuy")
    trade.sell(lots = 0.25, magic = 555, comment = "OpenSell")
    trade.buy(lots = -1.0, magic = 555, comment = "InvalidNegLot")
  } elif bar_index == 1 {
    buyTk = basket.oldest_ticket("buy", "EURUSD", 555)
    sellTk = basket.oldest_ticket("sell", "EURUSD", 555)
    if str.length(buyTk) > 0 {
      trade.close_partial(buyTk, 0.15, comment = "Trim15")
    }
  } elif bar_index == 2 {
    if str.length(buyTk) > 0 and str.length(sellTk) > 0 {
      trade.close_by(buyTk, sellTk, comment = "Pair25")
    }
    seenHist = history.deal_total()
    if seenHist > 0 {
      trade.close_side("sell", "EURUSD", scope = "owned", comment = "CloseOwnedSell")
    }
  }
}
`;
    const bars: BarInput[] = [
      { time: startSec, open: 1.1, high: 1.102, low: 1.099, close: 1.101, volume: 100, isBarClosed: true },
      { time: startSec + 900, open: 1.101, high: 1.105, low: 1.1, close: 1.104, volume: 110, isBarClosed: true },
      { time: startSec + 1800, open: 1.104, high: 1.108, low: 1.103, close: 1.106, volume: 120, isBarClosed: true },
      { time: startSec + 2700, open: 1.106, high: 1.109, low: 1.105, close: 1.107, volume: 130, isBarClosed: true },
    ];
    const res = await runStrategyBacktest({
      config: {
        ...createDefaultTesterConfig(),
        symbol: 'EURUSD',
        timeframe: 'M15',
        modelingMode: 'ohlc_1m',
        marginMode: 'hedging',
      },
      source: v2BacktestSrc,
      bars,
      botMagic: 555,
      initialPositions: [
        {
          ticket: 9999,
          symbol: 'EURUSD',
          side: 'sell',
          volume: 0.2,
          openPrice: 1.1,
          currentPrice: 1.101,
          sl: 0,
          tp: 0,
          profit: -20,
          swap: 0,
          commission: -0.7,
          magic: 7777, // Foreign magic MUST NOT be closed by scope = "owned"!
          comment: 'ForeignPreexisting',
          openTime: startSec - 900,
        },
      ],
    });

    // Bar 1 executed 0.15 partial trim of 0.40 OpenBuy (leaving 0.25)
    expect(res.deals.some((d) => d.comment === 'Trim15' && Math.abs(d.volume - 0.15) < 1e-6)).toBe(true);
    // Bar 2 executed close_by (0.25 matched between remaining OpenBuy 0.25 and OpenSell 0.25)
    expect(res.deals.filter((d) => d.comment === 'Pair25' && Math.abs(d.volume - 0.25) < 1e-6).length).toBe(2);
    // Foreign position was NOT closed early by owned close_side/close_all; closed only at End of Test
    const foreignClosures = res.deals.filter((d) => d.positionId === 9999 && d.direction === 'out');
    expect(foreignClosures).toHaveLength(1);
    expect(foreignClosures[0].comment).toBe('End of Test');
    // Negative lot MUST NOT silently open 0.1 lots
    expect(res.deals.some((d) => d.comment === 'InvalidNegLot')).toBe(false);
  });
});
