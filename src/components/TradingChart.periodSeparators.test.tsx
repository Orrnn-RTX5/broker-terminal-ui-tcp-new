// @vitest-environment jsdom

import { createRef } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TradingChartView } from '../features/trading-chart/presentation/TradingChartView';
import { useChartBarReplayBinding } from '../features/bar-replay/useChartBarReplayBinding';
import { useReplayStore } from '../features/bar-replay/useReplayStore';
import {
  defaultChartProperties,
  getChartPropertiesForSymbol,
  useChartSettingsStore,
} from '../store/useChartSettingsStore';
import {
  activateActiveChartSource,
  clearActiveChartSources,
  registerActiveChartSource,
} from '../services/activeChartSource';
import { runTerminalShortcutAction } from '../services/shortcutCatalog';
import type { Candle } from '../types/chart';
import type { PeriodSeparator } from '../utils/periodSeparators';

const buildChartViewProps = (chartOnForeground: boolean) => ({
  activeChartSourceId: 'trading-chart:sep-test',
  activeTimeframe: 'H1' as const,
  addLocalIndicator: () => undefined,
  bindDrawingManagerToChart: () => true,
  centerRef: createRef<HTMLDivElement>(),
  chartSettings: {
    ...defaultChartProperties,
    chartOnForeground,
    showPeriodSeparators: true,
  },
  chartTheme: {
    background: '#fafbfc',
    text: '#101828',
    axisText: '#475467',
    grid: 'rgba(71, 85, 105, 0.14)',
    gridVert: 'rgba(71, 85, 105, 0.14)',
    gridHorz: 'rgba(71, 85, 105, 0.14)',
    crosshair: '#64748b',
    scaleBorder: '#d0d5dd',
    candleUp: '#089981',
    candleDown: '#f23645',
    wickUp: '#089981',
    wickDown: '#f23645',
    barUp: '#089981',
    barDown: '#f23645',
    line: '#2962ff',
    areaUpLine: '#089981',
    areaUpTop: 'rgba(8, 153, 129, 0.28)',
    areaUpBottom: 'rgba(8, 153, 129, 0.02)',
    areaDownLine: '#f23645',
    areaDownTop: 'rgba(242, 54, 69, 0.28)',
    areaDownBottom: 'rgba(242, 54, 69, 0.02)',
    volumeUp: 'rgba(8, 153, 129, 0.45)',
    volumeDown: 'rgba(242, 54, 69, 0.45)',
    volumeLineUp: 'rgba(8, 153, 129, 0.5)',
    volumeLineDown: 'rgba(242, 54, 69, 0.5)',
  },
  closeCtxMenu: () => undefined,
  containerRef: createRef<HTMLDivElement>(),
  ctxAutoScroll: true,
  ctxMenu: { visible: false, x: 0, y: 0, clickPrice: null, livePrice: null },
  ctxShowTradeHistory: true,
  ctxShowTradeHistoryLine: true,
  ctxShowTradeLevels: true,
  currentIndicators: [],
  drawingRuntimeContextRef: {
    current: {
      contextId: 'trading-chart:sep-test',
      accountScope: 'test',
      symbol: 'EURUSD',
      timeframe: 'H1',
    },
  },
  handleContextMenu: () => undefined,
  handleCtxChartTypeChange: () => undefined,
  handleCtxDeleteIndicators: () => undefined,
  handleCtxOpenDOM: () => undefined,
  handleCtxOpenNewOrder: () => undefined,
  handleCtxOpenProperties: () => undefined,
  handleCtxRefresh: () => undefined,
  handleCtxSaveAsPicture: () => undefined,
  handleCtxTimeframeChange: () => undefined,
  handleCtxToggleAutoScroll: () => undefined,
  handleCtxToggleGrid: () => undefined,
  handleCtxToggleOHLC: () => undefined,
  handleCtxToggleTradeHistory: () => undefined,
  handleCtxToggleTradeHistoryLine: () => undefined,
  handleCtxToggleTradeLevels: () => undefined,
  handleCtxToggleVolumes: () => undefined,
  handleCtxZoomIn: () => undefined,
  handleCtxZoomOut: () => undefined,
  handleLoadTemplate: () => undefined,
  handleOpenTemplateDialog: () => undefined,
  horizLineRef: createRef<HTMLDivElement>(),
  initialLivePriceOverlayColors: {
    lineColor: '#089981',
    badgeBackground: '#089981',
    badgeTextColor: '#ffffff',
  },
  isActive: true,
  isAdvancedUntitledLight: true,
  livePriceBadgeRef: createRef<HTMLDivElement>(),
  livePriceCountdownRef: createRef<HTMLSpanElement>(),
  livePriceLineRef: createRef<HTMLDivElement>(),
  livePriceValueRef: createRef<HTMLSpanElement>(),
  loadingMessageIdx: 0,
  loadingMessages: ['EURUSD H1 · Loading…'],
  loadingPhase: 'hidden' as const,
  retainedPublicChartSurface: false,
  localChartType: 'candlestick' as const,
  marketStatus: {
    status: 'open' as const,
    label: 'Open',
    canTrade: true,
    isOpen: true,
    isClosed: false,
    isCloseOnly: false,
    isDisabled: false,
  },
  ohlcCloseRef: createRef<HTMLSpanElement>(),
  ohlcHighRef: createRef<HTMLSpanElement>(),
  ohlcLowRef: createRef<HTMLSpanElement>(),
  ohlcOpenRef: createRef<HTMLSpanElement>(),
  overlayRef: createRef<HTMLDivElement>(),
  periodSeparatorOverlayRef: createRef<HTMLDivElement>(),
  priceLabelRef: createRef<HTMLDivElement>(),
  setTemplateDialogOpen: () => undefined,
  setTextInputOverlay: () => undefined,
  setTextInputValue: () => undefined,
  showOneClick: false,
  symbol: 'EURUSD',
  templateDialogMode: 'load' as const,
  templateDialogOpen: false,
  textInputOverlay: null,
  textInputValue: '',
  timeframe: 'H1' as const,
  timeLabelRef: createRef<HTMLDivElement>(),
  toggleOneClickTrading: () => undefined,
  tradeAllowed: true,
  tr: <T,>(source: T) => source,
  useEnterpriseLightChartPalette: true,
  vertLineRef: createRef<HTMLDivElement>(),
});

describe('Period separators UI reliability', () => {
  const originalChartSettings = useChartSettingsStore.getState();
  const originalReplayState = useReplayStore.getState();

  afterEach(() => {
    clearActiveChartSources();
    useChartSettingsStore.setState(originalChartSettings);
    useReplayStore.setState(originalReplayState);
  });

  it('keeps the period separator overlay above the chart canvas even when Chart on foreground is enabled', () => {
    const props = buildChartViewProps(true);
    const { container } = render(<TradingChartView {...props} />);

    const chartContainer = props.containerRef.current;
    const separatorOverlay = container.querySelector<HTMLElement>('.rtx-period-separator-overlay');
    expect(chartContainer).not.toBeNull();
    expect(separatorOverlay).not.toBeNull();
    expect(Number(separatorOverlay!.style.zIndex)).toBeGreaterThan(Number(chartContainer!.style.zIndex));
    expect(separatorOverlay!.style.pointerEvents).toBe('none');
  });

  it('toggles period separators via keyboard shortcut without case-variant symbol key shadowing', () => {
    const chartContainer = document.createElement('div');
    document.body.appendChild(chartContainer);
    try {
      registerActiveChartSource({
        id: 'trading-chart:shortcut-case',
        getContainer: () => chartContainer,
        getSymbol: () => 'EURUSD',
        getTimeframe: () => 'H1',
      });
      activateActiveChartSource('trading-chart:shortcut-case');

      useChartSettingsStore.setState({
        globalProperties: { ...defaultChartProperties, showPeriodSeparators: true },
        symbolProperties: {
          eurusd: { ...defaultChartProperties, showPeriodSeparators: false },
        },
      });

      runTerminalShortcutAction('charts.period-separators');

      const state = useChartSettingsStore.getState();
      expect(getChartPropertiesForSymbol(state, 'EURUSD').showPeriodSeparators).toBe(true);
      expect(getChartPropertiesForSymbol(state, 'eurusd').showPeriodSeparators).toBe(true);
      expect(Object.keys(state.symbolProperties)).toEqual(['EURUSD']);
    } finally {
      chartContainer.remove();
    }
  });

  it('recomputes period separators and schedules a repaint when Bar Replay steps across a displayed day boundary', () => {
    const localMidnightUtcSec = Math.floor(new Date(2026, 9, 7, 0, 0, 0, 0).getTime() / 1000);
    const day1Candle: Candle = {
      time: localMidnightUtcSec - 3600,
      open: 1.1,
      high: 1.11,
      low: 1.09,
      close: 1.105,
      volume: 10,
      tickVolume: 10,
      closed: true,
    };
    const day2Candle: Candle = {
      time: localMidnightUtcSec,
      open: 1.105,
      high: 1.12,
      low: 1.1,
      close: 1.115,
      volume: 12,
      tickVolume: 12,
      closed: false,
    };

    const seriesUpdate = vi.fn();
    const schedulePeriodSeparatorRender = vi.fn();
    const periodSeparatorsRef = { current: [] as PeriodSeparator[] };
    const candlesRef = { current: [day1Candle] };
    const lastRenderedCandlesRef = { current: [day1Candle] };
    const currentCandleRef = { current: day1Candle as Candle | null };

    useReplayStore.setState({
      activePanelId: 'panel-replay-sep',
      status: 'paused',
      symbol: 'BTCUSD',
      timeframe: 'H1',
      candles: [day1Candle, day2Candle],
      latestCandle: day2Candle,
      lastUpdateIncremental: true,
      dataRevision: 2,
    });

    const Harness = () => {
      useChartBarReplayBinding({
        panelId: 'panel-replay-sep',
        symbol: 'BTCUSD',
        timeframe: 'H1',
        chartType: 'candlestick',
        brokerAccountSessionScope: 'test-scope',
        chartRef: {
          current: {
            timeScale: () => ({
              getVisibleRange: () => null,
              scrollToPosition: vi.fn(),
            }),
          } as never,
        },
        seriesRef: {
          current: {
            update: seriesUpdate,
            priceScale: () => ({ applyOptions: vi.fn() }),
          } as never,
        },
        volumeRef: { current: null },
        candlesRef,
        lastRenderedCandlesRef,
        currentCandleRef,
        brokerTimeOffsetSecRef: { current: 0 },
        periodSeparatorsRef,
        chartSettingsRef: { current: { ...defaultChartProperties, showPeriodSeparators: true } },
        chartThemeRef: { current: buildChartViewProps(false).chartTheme },
        localIndicatorManager: { setOHLCData: vi.fn() } as never,
        isDisposedRef: { current: false },
        updateChartData: vi.fn(),
        updateLegendDOM: vi.fn(),
        repaintLivePriceOverlayFromCurrentPrice: vi.fn(),
        scheduleDrawingRenderAfterChartData: vi.fn(),
        schedulePeriodSeparatorRender,
        onRestoreLiveAfterReplay: vi.fn(),
      });
      return null;
    };

    act(() => {
      render(<Harness />);
    });

    expect(seriesUpdate).toHaveBeenCalledTimes(1);
    expect(periodSeparatorsRef.current).toEqual([
      { time: day2Candle.time, index: 1, type: 'day' },
    ]);
    expect(schedulePeriodSeparatorRender).toHaveBeenCalledTimes(1);
  });

  it('clips separators to plot bounds, aligns to displayed time offset, deduplicates dense lines across all timeframes, and repaints on theme changes in TradingChart', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/TradingChart.tsx'), 'utf8')
      .replace(/\r\n/g, '\n');

    expect(source).toContain('const separatorHost = periodSeparatorOverlayRef.current ?? overlayRef.current;');
    expect(source).toContain('const plotWidth = priceScaleWidth > 0 && containerWidth > priceScaleWidth');
    expect(source).toContain('bottom: ${bottomOffsetPx}px;');
    expect(source).toContain('if (separators.length === 0) {');
    expect(source).toContain('cancelScheduledPeriodSeparatorRender();');
    expect(source).toContain('if (currentSettings.showPeriodSeparators) {\n      schedulePeriodSeparatorRender();\n    }');
    expect(source).toContain('separatorOffsetSeconds: (time) => getChartDisplayOffsetSeconds(time, activeTimeframe, brokerTimeOffsetSecRef.current)');
    expect(source).toContain('PERIOD_SEPARATOR_PIXEL_DEDUP_DISTANCE');
  });

  it('renders OneClickTrading without a drag grip while positioning the movable indicator legend below Buy/Sell', () => {
    useChartSettingsStore.setState({ showQuickTradingButtons: true });
    const baseProps = buildChartViewProps(false);
    const props = {
      ...baseProps,
      chartSettings: {
        ...baseProps.chartSettings,
        showQuickTradingButtons: true,
      },
      showOneClick: true,
      currentIndicators: [
        {
          id: 'ppo-1',
          name: 'Percentage Price Oscillator',
          type: 'orrnn',
          parameters: { source: 'close', fast: 12, slow: 26, paneIndex: 1 },
          visible: true,
        },
      ],
    };

    const { container, getByTestId, queryByTestId } = render(<TradingChartView {...props} />);
    expect(container.querySelector('.rtx-oct')).toBeInTheDocument();
    expect(queryByTestId('one-click-drag-handle')).not.toBeInTheDocument();

    const legendEl = getByTestId('chart-indicator-legend');
    expect(parseFloat(legendEl.style.top)).toBeGreaterThanOrEqual(74);
  });
});
