/* Copyright (c) 2026 Orrnn */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  createChart,
  LineSeries,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type SeriesType,
  type Time,
} from 'lightweight-charts';
import { useTesterSessionStore } from '../../../store/useTesterSessionStore';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import {
  resolveVisualReplayPalette,
  VisualReplayController,
  type VisualReplayUiSnapshot,
} from '../../visual-replay/VisualReplayController';
import { VisualReplayToolbar } from '../../visual-replay/VisualReplayToolbar';
import { VisualReplayBottomTabs } from '../../visual-replay/VisualReplayBottomTabs';
import {
  toVisualFrameDelta,
  type TesterReplayFrame,
} from '../services/strategyTesterRunner';

export interface ReplayChartHostHandle {
  chart: IChartApi;
  candleSeries: ISeriesApi<SeriesType>;
  addIndicatorSeries: (id: string, title: string, color?: string) => ISeriesApi<SeriesType>;
  dispose: () => void;
}

export interface VisualReplayDockTabProps {
  onCloseReplay: () => void;
  frames?: readonly TesterReplayFrame[];
  symbol?: string;
  timeframe?: string;
  depositCurrency?: string;
  initialDeposit?: number;
  autoPlayOnLoad?: boolean;
  chartHostFactory?: (container: HTMLElement) => ReplayChartHostHandle;
  onControllerReady?: (controller: VisualReplayController) => void;
}

const readThemeVar = (name: string, fallback: string): string => {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return fallback;
  const val = getComputedStyle(document.documentElement).getPropertyValue(name)?.trim();
  return val && val.length > 0 ? val : fallback;
};

const toTimeSec = (time: number): number =>
  time > 1_000_000_000_000 ? Math.floor(time / 1000) : Math.floor(time);

function createDefaultReplayChartHost(container: HTMLElement): ReplayChartHostHandle | null {
  try {
    // Guard against headless test DOMs (e.g. jsdom) where Canvas 2D lacks setLineDash
    // so lightweight-charts does not schedule an rAF paint that throws uncaught errors.
    if (typeof document !== 'undefined') {
      const probeCanvas = document.createElement('canvas');
      const probeCtx = typeof probeCanvas.getContext === 'function' ? probeCanvas.getContext('2d') : null;
      if (!probeCtx || typeof probeCtx.setLineDash !== 'function') {
        return null;
      }
    }
    const palette = resolveVisualReplayPalette();
    const bgColor = readThemeVar('--bg-primary', 'transparent');
    const textColor = readThemeVar('--text-secondary', palette.textPrimary);
    const gridColor = readThemeVar('--border-primary', 'transparent');
    const width = Math.max(240, container.clientWidth || 640);
    const height = Math.max(120, container.clientHeight || 200);

    const chart = createChart(container, {
      width,
      height,
      localization: { dateFormat: "dd MMM 'yy" },
      layout: {
        background: { color: bgColor },
        textColor,
        fontFamily: readThemeVar('--font-sans', 'Segoe UI, sans-serif'),
        fontSize: 11,
        // RTX5 terminal chart: no third-party branding watermark.
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      rightPriceScale: {
        borderColor: gridColor,
      },
      timeScale: {
        borderColor: gridColor,
        timeVisible: true,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: palette.buy,
      downColor: palette.sell,
      borderUpColor: palette.buy,
      borderDownColor: palette.sell,
      wickUpColor: palette.buy,
      wickDownColor: palette.sell,
    });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (rect && rect.width > 0 && rect.height > 0) {
          chart.applyOptions({ width: Math.floor(rect.width), height: Math.floor(rect.height) });
        }
      });
      resizeObserver.observe(container);
    }

    const indicatorFallbackColors = [palette.info, palette.warning, palette.primary, palette.buy];
    let indicatorIdx = 0;

    return {
      chart,
      candleSeries,
      addIndicatorSeries: (_id, title, color) => {
        const resolved = color && !color.startsWith('token:')
          ? color
          : indicatorFallbackColors[indicatorIdx++ % indicatorFallbackColors.length];
        return chart.addSeries(LineSeries, {
          color: resolved,
          lineWidth: 2,
          title,
          priceLineVisible: false,
          lastValueVisible: true,
        });
      },
      dispose: () => {
        resizeObserver?.disconnect();
        try {
          chart.remove();
        } catch {
          // Ignore chart teardown errors in disposed containers.
        }
      },
    };
  } catch {
    return null;
  }
}

export const VisualReplayDockTab: React.FC<VisualReplayDockTabProps> = memo(function VisualReplayDockTab({
  onCloseReplay,
  frames: framesProp,
  symbol: symbolProp,
  timeframe: timeframeProp,
  depositCurrency: currencyProp,
  initialDeposit: depositProp,
  autoPlayOnLoad,
  chartHostFactory,
  onControllerReady,
}) {
  const tr = useUiTranslation();
  const storeSymbol = useTesterSessionStore((s) => s.config.symbol || 'EURUSD');
  const storeTimeframe = useTesterSessionStore((s) => s.config.timeframe || 'M15');
  const storeCurrency = useTesterSessionStore((s) => s.config.depositCurrency || 'USD');
  const storeInitialDeposit = useTesterSessionStore((s) => s.config.initialDeposit || 10_000);
  const storeConfigVisualMode = useTesterSessionStore((s) => s.config.visualMode);
  const storeFrames = useTesterSessionStore((s) => s.replayFrames);

  const symbol = symbolProp ?? storeSymbol;
  const timeframe = timeframeProp ?? storeTimeframe;
  const currency = currencyProp ?? storeCurrency;
  const initialDeposit = depositProp ?? storeInitialDeposit;
  const frames = framesProp ?? storeFrames;
  const shouldAutoPlay = autoPlayOnLoad ?? storeConfigVisualMode;

  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartHostRef = useRef<ReplayChartHostHandle | null>(null);
  const indicatorSeriesRef = useRef<Map<string, ISeriesApi<SeriesType>>>(new Map());
  const framesRef = useRef<readonly TesterReplayFrame[]>(frames);
  const prevFramesRef = useRef<readonly TesterReplayFrame[] | null>(null);
  framesRef.current = frames;
  const cursorRef = useRef<number>(-1);
  const playTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const speedRef = useRef<number>(1);
  const isPlayingRef = useRef<boolean>(false);

  const [controller, setController] = useState<VisualReplayController | null>(null);
  const [cursorIndex, setCursorIndex] = useState<number>(-1);
  const [uiSnapshot, setUiSnapshot] = useState<VisualReplayUiSnapshot | null>(null);

  const stopPlaybackTimer = useCallback(() => {
    if (playTimerRef.current !== null) {
      clearInterval(playTimerRef.current);
      playTimerRef.current = null;
    }
  }, []);

  const ensureIndicatorSeries = useCallback(
    (id: string, title: string, color?: string): ISeriesApi<SeriesType> | null => {
      const host = chartHostRef.current;
      if (!host) return null;
      const existing = indicatorSeriesRef.current.get(id);
      if (existing) return existing;
      const created = host.addIndicatorSeries(id, title, color);
      indicatorSeriesRef.current.set(id, created);
      return created;
    },
    [],
  );

  const pushFrameIndicators = useCallback(
    (frame: TesterReplayFrame) => {
      if (frame.indicators.length === 0) return;
      const t = toTimeSec(frame.bar.time) as Time;
      for (const ind of frame.indicators) {
        if (!Number.isFinite(ind.value)) continue;
        const s = ensureIndicatorSeries(ind.id, ind.title, ind.color);
        s?.update({ time: t, value: ind.value });
      }
    },
    [ensureIndicatorSeries],
  );

  const seekToFrame = useCallback(
    (targetIdx: number, ctrlOverride?: VisualReplayController | null) => {
      const activeCtrl = ctrlOverride ?? controller;
      const list = framesRef.current;
      if (!activeCtrl || list.length === 0) return;
      const clamped = Math.max(0, Math.min(list.length - 1, Math.trunc(targetIdx)));
      const prevCursor = cursorRef.current;

      if (clamped > prevCursor) {
        for (let i = prevCursor + 1; i <= clamped; i++) {
          const f = list[i];
          activeCtrl.enqueueFrame(toVisualFrameDelta(f, currency));
          pushFrameIndicators(f);
        }
        cursorRef.current = clamped;
        setCursorIndex(clamped);
        activeCtrl.flushNow();
        setUiSnapshot(activeCtrl.getUiSnapshot());
        return;
      }

      if (clamped < prevCursor || prevCursor === -1) {
        const lastSec = toTimeSec(list[clamped].bar.time);
        activeCtrl.resetReplayState(
          {
            balance: initialDeposit,
            equity: initialDeposit,
            freeMargin: initialDeposit,
            margin: 0,
            floatingPnL: 0,
            marginLevel: 0,
            currency,
            currencyDigits: 2,
          },
          lastSec,
        );

        const host = chartHostRef.current;
        if (host) {
          const candles: CandlestickData<Time>[] = [];
          const indMap = new Map<string, { title: string; color?: string; pts: Array<{ time: Time; value: number }> }>();
          for (let i = 0; i <= clamped; i++) {
            const f = list[i];
            const t = toTimeSec(f.bar.time) as Time;
            candles.push({
              time: t,
              open: f.bar.open,
              high: f.bar.high,
              low: f.bar.low,
              close: f.bar.close,
            });
            for (const ind of f.indicators) {
              if (!Number.isFinite(ind.value)) continue;
              let entry = indMap.get(ind.id);
              if (!entry) {
                entry = { title: ind.title, color: ind.color, pts: [] };
                indMap.set(ind.id, entry);
              }
              entry.pts.push({ time: t, value: ind.value });
            }
          }
          host.candleSeries.setData(candles);
          for (const [id, entry] of indMap) {
            const s = ensureIndicatorSeries(id, entry.title, entry.color);
            s?.setData(entry.pts);
          }
        }

        for (let i = 0; i <= clamped; i++) {
          const delta = toVisualFrameDelta(list[i], currency);
          activeCtrl.enqueueFrame({
            ...delta,
            bars: undefined,
          });
        }
        cursorRef.current = clamped;
        setCursorIndex(clamped);
        activeCtrl.flushNow();
        setUiSnapshot(activeCtrl.getUiSnapshot());
      }
    },
    [controller, currency, ensureIndicatorSeries, initialDeposit, pushFrameIndicators],
  );

  const startPlaybackLoop = useCallback(
    (ctrl: VisualReplayController) => {
      stopPlaybackTimer();
      isPlayingRef.current = true;
      const speed = Math.max(1, speedRef.current);
      const intervalMs = Math.max(16, Math.round(450 / speed));
      const framesPerTick = speed >= 50 ? 3 : speed >= 20 ? 2 : 1;

      playTimerRef.current = setInterval(() => {
        if (!isPlayingRef.current) return;
        const list = framesRef.current;
        if (list.length === 0) return;
        const nextIdx = Math.min(list.length - 1, cursorRef.current + framesPerTick);
        if (nextIdx > cursorRef.current) {
          seekToFrame(nextIdx, ctrl);
        }
        if (nextIdx >= list.length - 1) {
          isPlayingRef.current = false;
          stopPlaybackTimer();
        }
      }, intervalMs);
    },
    [seekToFrame, stopPlaybackTimer],
  );

  useEffect(() => {
    const instance = new VisualReplayController({
      symbol,
      timeframe,
      initialAccount: {
        balance: initialDeposit,
        equity: initialDeposit,
        freeMargin: initialDeposit,
        currency,
      },
    });

    if (chartContainerRef.current) {
      const host = chartHostFactory
        ? chartHostFactory(chartContainerRef.current)
        : createDefaultReplayChartHost(chartContainerRef.current);
      if (host) {
        chartHostRef.current = host;
        instance.attachChart(host.chart, host.candleSeries);
      }
    }

    const unsubUi = instance.subscribeThrottledState((snap) => {
      setUiSnapshot(snap);
    });

    setController(instance);
    onControllerReady?.(instance);

    const indicatorSeriesMap = indicatorSeriesRef.current;
    return () => {
      isPlayingRef.current = false;
      stopPlaybackTimer();
      unsubUi();
      instance.dispose();
      chartHostRef.current?.dispose();
      chartHostRef.current = null;
      indicatorSeriesMap.clear();
      setController(null);
    };
    // Intentionally construct isolated replay controller + chart host once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!controller) return;
    controller.setCommandHandler((cmd) => {
      const list = framesRef.current;
      switch (cmd.type) {
        case 'play': {
          if (list.length === 0) return;
          if (cursorRef.current >= list.length - 1) {
            seekToFrame(0, controller);
          }
          startPlaybackLoop(controller);
          break;
        }
        case 'pause': {
          isPlayingRef.current = false;
          stopPlaybackTimer();
          break;
        }
        case 'step_bar':
        case 'step_tick': {
          isPlayingRef.current = false;
          stopPlaybackTimer();
          if (list.length === 0) return;
          const next = Math.min(list.length - 1, cursorRef.current + 1);
          seekToFrame(next, controller);
          break;
        }
        case 'set_speed': {
          speedRef.current = cmd.speed;
          if (isPlayingRef.current) {
            startPlaybackLoop(controller);
          }
          break;
        }
        case 'skip_to_date': {
          if (list.length === 0) return;
          const targetIdx = list.findIndex((f) => f.timeMs >= cmd.targetTimeMs);
          seekToFrame(targetIdx >= 0 ? targetIdx : list.length - 1, controller);
          break;
        }
        case 'close': {
          isPlayingRef.current = false;
          stopPlaybackTimer();
          break;
        }
      }
    });
  }, [controller, seekToFrame, startPlaybackLoop, stopPlaybackTimer]);

  useEffect(() => {
    controller?.setSessionMetadata(symbol, timeframe);
  }, [controller, symbol, timeframe]);

  useEffect(() => {
    if (!controller) return;
    if (frames.length === 0) {
      isPlayingRef.current = false;
      stopPlaybackTimer();
      cursorRef.current = -1;
      setCursorIndex(-1);
      controller.resetReplayState({
        balance: initialDeposit,
        equity: initialDeposit,
        freeMargin: initialDeposit,
        currency,
      });
      chartHostRef.current?.candleSeries.setData([]);
      for (const s of indicatorSeriesRef.current.values()) {
        s.setData([]);
      }
      return;
    }

    if (prevFramesRef.current !== frames) {
      prevFramesRef.current = frames;
      cursorRef.current = -1;
      seekToFrame(0, controller);
      if (shouldAutoPlay && frames.length > 1) {
        controller.play();
      }
    }
  }, [controller, currency, frames, initialDeposit, seekToFrame, shouldAutoPlay, stopPlaybackTimer]);

  const activeFrame = cursorIndex >= 0 && cursorIndex < frames.length ? frames[cursorIndex] : null;
  const digits = resolveAccountCurrencyDigits({ currency });
  const snapAccount = uiSnapshot?.account;
  const liveBalance = snapAccount?.balance ?? activeFrame?.balance ?? initialDeposit;
  const liveEquity = snapAccount?.equity ?? activeFrame?.equity ?? initialDeposit;
  const liveFloating = snapAccount?.floatingPnL ?? activeFrame?.floatingPnL ?? 0;
  const openTradesCount = uiSnapshot?.positions.length ?? activeFrame?.positions.length ?? 0;

  const maxFrameIdx = Math.max(0, frames.length - 1);
  const displayStep = cursorIndex >= 0 ? cursorIndex + 1 : 0;

  const indicatorReadout = useMemo(
    () => activeFrame?.indicators.slice(0, 4) ?? [],
    [activeFrame],
  );

  return (
    <div
      data-testid="visual-replay-dock-tab"
      className="flex h-full min-h-0 flex-col"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
      }}
    >
      {controller && (
        <VisualReplayToolbar
          controller={controller}
          symbol={symbol}
          timeframe={timeframe}
          onClose={onCloseReplay}
        />
      )}

      {/* Scrubbing & Live Equity / Open Trades Telemetry Strip */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 px-2.5 py-1 text-[11px] shrink-0"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderBottom: '1px solid var(--border-primary)',
          color: 'var(--text-secondary)',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <span>
            {tr('Balance')}:{' '}
            <strong data-testid="replay-live-balance" style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
              {formatAccountAmount(liveBalance, digits)} {currency}
            </strong>
          </span>
          <span>
            {tr('Equity')}:{' '}
            <strong data-testid="replay-live-equity" style={{ color: 'var(--color-info)', fontFamily: 'var(--font-mono)' }}>
              {formatAccountAmount(liveEquity, digits)} {currency}
            </strong>
          </span>
          <span>
            {tr('Floating')}:{' '}
            <strong
              data-testid="replay-live-floating"
              style={{
                color: liveFloating > 0 ? 'var(--color-profit)' : liveFloating < 0 ? 'var(--color-loss)' : 'var(--text-primary)',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {liveFloating > 0 ? '+' : ''}{formatAccountAmount(liveFloating, digits)} {currency}
            </strong>
          </span>
          <span>
            {tr('Open Trades')}:{' '}
            <strong data-testid="replay-open-trades-count" style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
              {openTradesCount}
            </strong>
          </span>
          {indicatorReadout.map((ind) => (
            <span key={ind.id} style={{ fontFamily: 'var(--font-mono)' }}>
              {ind.title}: <strong style={{ color: 'var(--text-primary)' }}>{ind.value.toFixed(4)}</strong>
            </span>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="visual-replay-seek-slider" className="text-[11px]">
            {tr('Seek')}
          </label>
          <input
            id="visual-replay-seek-slider"
            data-testid="replay-seek-slider"
            type="range"
            min={0}
            max={maxFrameIdx}
            step={1}
            disabled={frames.length <= 1}
            value={Math.max(0, cursorIndex)}
            aria-label={tr('Seek replay frame')}
            onChange={(e) => {
              if (controller) {
                isPlayingRef.current = false;
                stopPlaybackTimer();
                controller.pause();
                seekToFrame(Number(e.target.value), controller);
              }
            }}
            className="w-36 cursor-pointer disabled:opacity-45"
          />
          <span
            data-testid="replay-frame-counter"
            style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}
          >
            {displayStep}/{frames.length}
          </span>
        </div>
      </div>

      {/* Replay Chart Canvas Host + Replay Bottom Tabs */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          ref={chartContainerRef}
          data-testid="visual-replay-chart-host"
          className="relative h-[160px] min-h-[110px] w-full shrink-0"
          style={{
            backgroundColor: 'var(--bg-primary)',
            borderBottom: '1px solid var(--border-primary)',
          }}
        >
          {frames.length === 0 && (
            <div
              className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] italic"
              style={{ color: 'var(--text-tertiary)' }}
            >
              {tr('Enable Visual Mode in Strategy Tester and press Start to stream replay bars & trades.')}
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          {controller && <VisualReplayBottomTabs controller={controller} />}
        </div>
      </div>
    </div>
  );
});
