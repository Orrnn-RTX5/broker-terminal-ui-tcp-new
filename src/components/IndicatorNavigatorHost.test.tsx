// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistogramSeries, LineSeries, LineStyle } from 'lightweight-charts';
import { clearActiveChartSources, registerActiveChartSource } from '../services/activeChartSource';
import { commandBus } from '../services/commandBus';
import { IndicatorManager } from '../services/indicatorManager';
import { defaultChartProperties, useChartSettingsStore } from '../store/useChartSettingsStore';
import {
  APPLIED_PRICE_OPTIONS,
  extractAppliedPrice,
  type IndicatorConfig,
} from '../features/trading-chart/model/indicatorSpecs';
import { useTradingChartContextMenuController } from '../features/trading-chart/runtime/useTradingChartContextMenu';
import type { ChartTemplate } from '../store/useTemplateStore';
import { processWorkerMessage } from '../workers/aggregation.worker';
import type { ChartCommandTarget } from '../services/chartCommandTarget';
import type { IndicatorNavigatorProps } from './IndicatorNavigator';
import { IndicatorNavigatorHost } from './IndicatorNavigatorHost';

const fixture = vi.hoisted(() => ({
  active: {} as ChartCommandTarget,
  dialogRender: vi.fn(),
  workerManagerOverride: null as Record<string, unknown> | null,
}));
vi.mock('../services/aggregationWorkerManager', async importOriginal => {
  const original = await importOriginal<typeof import('../services/aggregationWorkerManager')>();
  return {
    ...original,
    getWorkerManager: () => fixture.workerManagerOverride ?? original.getWorkerManager(),
  };
});
vi.mock('../services/chartCommandTarget', () => ({
  getActiveChartCommandTarget: (fallbackSymbol?: string, fallbackTimeframe?: string) => ({
    ...fixture.active,
    symbol: fixture.active.symbol ?? fallbackSymbol,
    timeframe: fixture.active.timeframe ?? fallbackTimeframe,
  }),
}));
vi.mock('./IndicatorNavigator', async importOriginal => {
  const original = await importOriginal<typeof import('./IndicatorNavigator')>();
  return {
    ...original,
    IndicatorNavigator: (props: IndicatorNavigatorProps) => {
      fixture.dialogRender();
      return <original.IndicatorNavigator {...props} />;
    },
  };
});

const open = (payload: { category?: string; indicatorId?: string; targetContextId?: string; symbol?: string } = {}) => {
  act(() => { commandBus.dispatch({ type: 'OPEN_INDICATOR_LIST', payload }); });
};
const releases: Array<() => void> = [];
const captureAdds = () => {
  const listener = vi.fn();
  releases.push(commandBus.subscribe('ADD_INDICATOR', listener));
  return listener;
};

beforeEach(() => {
  fixture.active = { targetContextId: 'chart-a', symbol: 'EURUSD.r', timeframe: 'M5' };
  fixture.dialogRender.mockClear();
  useChartSettingsStore.setState({ globalProperties: { ...defaultChartProperties }, symbolProperties: {} });
});
afterEach(() => {
  cleanup();
  clearActiveChartSources();
  fixture.workerManagerOverride = null;
  document.body.replaceChildren();
  releases.splice(0).forEach(release => release());
});

describe('indicator navigator isolated ownership', () => {
  it('opens and closes immediately without rendering the terminal or workspace again', () => {
    const terminalRender = vi.fn();
    const workspaceRender = vi.fn();
    function Workspace() { workspaceRender(); return <div>Workspace</div>; }
    function Terminal() {
      terminalRender();
      return <><Workspace /><IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" /></>;
    }
    render(<Terminal />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    open();
    expect(screen.getByRole('dialog', { name: 'Indicators' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(terminalRender).toHaveBeenCalledOnce();
    expect(workspaceRender).toHaveBeenCalledOnce();
  });

  it('does not rerender the open indicator catalog when unrelated parent state updates', () => {
    const contents = (revision: number) => <>
      <div>{revision}</div><IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" />
    </>;
    const view = render(contents(0));
    open();
    expect(fixture.dialogRender).toHaveBeenCalledOnce();
    view.rerender(contents(1));
    expect(fixture.dialogRender).toHaveBeenCalledOnce();
  });

  it('keeps the chart selected at opening even if the active chart changes before Add', () => {
    const adds = captureAdds();
    render(<IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" />);
    open({ category: 'Trend' });
    fixture.active = { targetContextId: 'chart-b', symbol: 'GBPUSD', timeframe: 'H1' };
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]);
    expect(adds).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^ma-\d+$/), name: 'Moving Average', indicatorType: 'ma',
      params: { period: 20, type: 'SMA' }, targetContextId: 'chart-a', symbol: 'EURUSD.r',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('honors an explicit command target and initial category', () => {
    const adds = captureAdds();
    render(<IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" />);
    open({ category: 'Oscillators', targetContextId: 'chart-explicit', symbol: 'XAUUSD.r' });
    expect(screen.getByRole('button', { name: 'Oscillators' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]);
    expect(adds).toHaveBeenCalledWith(expect.objectContaining({
      indicatorType: 'rsi', params: { period: 14 }, targetContextId: 'chart-explicit', symbol: 'XAUUSD.r',
    }));
  });

  it('resolves the current chart on Add when no target existed at opening', () => {
    const adds = captureAdds();
    fixture.active = {};
    render(<IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" />);
    open();
    fixture.active = { targetContextId: 'chart-late', symbol: 'GBPUSD', timeframe: 'H1' };
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]);
    expect(adds).toHaveBeenCalledWith(expect.objectContaining({ targetContextId: 'chart-late', symbol: 'GBPUSD' }));
  });

  it('enables tick volume on the captured symbol without adding a duplicate indicator', () => {
    const adds = captureAdds();
    render(<IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" />);
    open({ category: 'Volume' });
    fixture.active = { targetContextId: 'chart-b', symbol: 'GBPUSD' };
    fireEvent.click(screen.getByRole('button', { name: 'Enable' }));
    expect(useChartSettingsStore.getState().symbolProperties['EURUSD.r']).toMatchObject({
      showTickVolumes: true, showRealVolumes: false,
    });
    expect(useChartSettingsStore.getState().symbolProperties.GBPUSD).toBeUndefined();
    expect(adds).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('preserves the selected-symbol and global volume fallback when no chart is registered', () => {
    fixture.active = {};
    const view = render(<IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" />);
    open({ category: 'Volume' });
    fireEvent.click(screen.getByRole('button', { name: 'Enable' }));
    expect(useChartSettingsStore.getState().symbolProperties.BTCUSD).toMatchObject({ showTickVolumes: true, showRealVolumes: false });
    view.rerender(<IndicatorNavigatorHost selectedSymbol="" timeframe="M1" />);
    open({ category: 'Volume' });
    fireEvent.click(screen.getByRole('button', { name: 'Enable' }));
    expect(useChartSettingsStore.getState().globalProperties).toMatchObject({ showTickVolumes: true, showRealVolumes: false });
  });

  it('restores focus and resets search/category on the next opening', () => {
    render(<><button>Open</button><IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" /></>);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    open({ category: 'Trend' });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Average' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(opener).toHaveFocus();
    open({ category: 'Oscillators' });
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'RSI' })).toBeInTheDocument();
  });

  it('retains one command owner through StrictMode replay and removes it on unmount', () => {
    const beforeList = commandBus.getSubscriberCount('OPEN_INDICATOR_LIST');
    const beforeProps = commandBus.getSubscriberCount('OPEN_INDICATOR_PROPERTIES');
    const view = render(<StrictMode><IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" /></StrictMode>);
    expect(commandBus.getSubscriberCount('OPEN_INDICATOR_LIST')).toBe(beforeList + 1);
    expect(commandBus.getSubscriberCount('OPEN_INDICATOR_PROPERTIES')).toBe(beforeProps + 1);
    view.unmount();
    expect(commandBus.getSubscriberCount('OPEN_INDICATOR_LIST')).toBe(beforeList);
    expect(commandBus.getSubscriberCount('OPEN_INDICATOR_PROPERTIES')).toBe(beforeProps);
  });

  it('syncs active indicators from activeChartSource and dispatches toggle, remove, clear-all, and update commands', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    let chartIndicators: IndicatorConfig[] = [
      {
        id: 'sma-100',
        name: 'Moving Average',
        type: 'sma',
        parameters: { period: 20 },
        visible: true,
        color: '#2196f3',
        lineWidth: 2,
        lineStyle: 'solid',
        appliedPrice: 'close',
        window: 'overlay',
      },
    ];
    releases.push(registerActiveChartSource({
      id: 'chart-a',
      getContainer: () => container,
      getSymbol: () => 'EURUSD.r',
      getTimeframe: () => 'M5',
      getIndicators: () => chartIndicators,
    }));

    const updates = vi.fn();
    const toggles = vi.fn();
    const removes = vi.fn();
    const clears = vi.fn();
    releases.push(
      commandBus.subscribe('UPDATE_INDICATOR', updates),
      commandBus.subscribe('TOGGLE_INDICATOR', toggles),
      commandBus.subscribe('REMOVE_INDICATOR', removes),
      commandBus.subscribe('REMOVE_ALL_INDICATORS', clears),
    );

    render(<IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" />);
    open();

    const activeSection = screen.getByRole('region', { name: 'Active Indicators' });
    expect(within(activeSection).getByText('Moving Average (20)')).toBeInTheDocument();

    fireEvent.click(within(activeSection).getByRole('button', { name: 'Hide' }));
    expect(toggles).toHaveBeenCalledExactlyOnceWith({ id: 'sma-100', targetContextId: 'chart-a' });

    fireEvent.click(within(activeSection).getByRole('button', { name: 'Properties' }));
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(updates).toHaveBeenCalledExactlyOnceWith({
      id: 'sma-100',
      targetContextId: 'chart-a',
      patch: {
        parameters: { period: 50 },
        appliedPrice: 'close',
        color: '#2196f3',
        lineWidth: 2,
        lineStyle: 'solid',
      },
    });

    // Simulate chart updating indicators and emitting indicators:changed
    chartIndicators = [
      { ...chartIndicators[0], parameters: { period: 50 }, visible: false },
    ];
    act(() => {
      window.dispatchEvent(new CustomEvent('indicators:changed', { detail: { contextId: 'chart-a', count: 1 } }));
    });
    expect(screen.getByText('Moving Average (50)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(removes).toHaveBeenCalledExactlyOnceWith({ id: 'sma-100', targetContextId: 'chart-a' });

    fireEvent.click(screen.getByRole('button', { name: 'Delete All' }));
    expect(clears).toHaveBeenCalledExactlyOnceWith({ targetContextId: 'chart-a' });
  });

  it('opens directly into Indicator Properties via OPEN_INDICATOR_PROPERTIES', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    releases.push(registerActiveChartSource({
      id: 'chart-a',
      getContainer: () => container,
      getIndicators: () => [
        {
          id: 'rsi-77',
          name: 'RSI',
          type: 'rsi',
          parameters: { period: 14 },
          visible: true,
          color: '#ff9800',
          lineWidth: 2,
          lineStyle: 'solid',
          appliedPrice: 'close',
          window: 'separate',
        },
      ],
    }));

    const updates = vi.fn();
    releases.push(commandBus.subscribe('UPDATE_INDICATOR', updates));

    render(<IndicatorNavigatorHost selectedSymbol="BTCUSD" timeframe="M1" />);
    act(() => {
      commandBus.dispatch({
        type: 'OPEN_INDICATOR_PROPERTIES',
        payload: { indicatorId: 'rsi-77', targetContextId: 'chart-a' },
      });
    });

    expect(screen.getByRole('dialog', { name: 'Indicator Properties' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(updates).toHaveBeenCalledExactlyOnceWith({
      id: 'rsi-77',
      targetContextId: 'chart-a',
      patch: {
        parameters: { period: 9 },
        appliedPrice: 'close',
        color: '#ff9800',
        lineWidth: 2,
        lineStyle: 'solid',
      },
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('MT5 indicator math, manager rendering, and template style preservation', () => {
  it('computes EMA with exact zero intermediate values, Wilder RSI with flat-50, SMA-signal MACD, and HLCC/4 weighted close', () => {
    const emaRes = processWorkerMessage({
      type: 'ema',
      requestId: 'ema-zero',
      data: { prices: [1, -1, 2, 0], period: 2 },
    });
    expect(emaRes.type).toBe('success');
    const ema = emaRes.result as number[];
    expect(Number.isNaN(ema[0])).toBe(true);
    expect(ema[1]).toBe(0);
    expect(ema[2]).toBeCloseTo(4 / 3, 10);

    const invalidEma = processWorkerMessage({
      type: 'ema',
      requestId: 'ema-bad-period',
      data: { prices: [1, 2, 3], period: 0 },
    });
    expect((invalidEma.result as number[]).every((v) => Number.isNaN(v))).toBe(true);

    const rsiRes = processWorkerMessage({
      type: 'rsi',
      requestId: 'rsi-wilder',
      data: { prices: [10, 12, 11, 14, 15, 13], period: 3 },
    });
    const rsi = rsiRes.result as number[];
    expect(rsi.slice(0, 3).every((v) => Number.isNaN(v))).toBe(true);
    expect(rsi[3]).toBeCloseTo(100 - 100 / 6, 8);
    expect(rsi[4]).toBeCloseTo(100 - 100 / 7.5, 8);
    expect(rsi[5]).toBeCloseTo((100 * 26) / 48, 8);

    const flatRsi = (processWorkerMessage({
      type: 'rsi',
      requestId: 'rsi-flat',
      data: { prices: [100, 100, 100, 100, 100], period: 3 },
    }).result as number[]);
    expect(flatRsi.slice(0, 3).every((v) => Number.isNaN(v))).toBe(true);
    expect(flatRsi.slice(3)).toEqual([50, 50]);

    const shortRsi = (processWorkerMessage({
      type: 'rsi',
      requestId: 'rsi-short',
      data: { prices: [10, 11, 12], period: 3 },
    }).result as number[]);
    expect(shortRsi).toHaveLength(3);
    expect(shortRsi.every((v) => Number.isNaN(v))).toBe(true);

    const macdPrices = [10, 11, 12, 11, 13, 14, 13, 15, 16, 14, 13, 12];
    const macdRes = processWorkerMessage({
      type: 'macd',
      requestId: 'macd-sma',
      data: { prices: macdPrices, fastPeriod: 3, slowPeriod: 5, signalPeriod: 3 },
    }).result as { macd: number[]; signal: number[]; histogram: number[] };
    expect(macdRes.macd).toHaveLength(macdPrices.length);
    expect(macdRes.signal).toHaveLength(macdPrices.length);
    expect(macdRes.histogram).toHaveLength(macdPrices.length);
    // First valid MACD is at index 4 (slowPeriod - 1), first valid 3-period SMA signal is at index 6
    expect(macdRes.signal.slice(0, 6).every((v) => Number.isNaN(v))).toBe(true);
    const expectedSignalAt6 = (macdRes.macd[4] + macdRes.macd[5] + macdRes.macd[6]) / 3;
    expect(macdRes.signal[6]).toBeCloseTo(expectedSignalAt6, 10);
    expect(macdRes.histogram[6]).toBeCloseTo(macdRes.macd[6] - expectedSignalAt6, 10);

    expect(extractAppliedPrice({ open: 10, high: 20, low: 8, close: 16 }, 'ohlc4')).toBe(15);
    expect(APPLIED_PRICE_OPTIONS.find((opt) => opt.value === 'ohlc4')?.label).toBe('Weighted Close (HLCC/4)');
  });

  it('creates MACD 3-series, RSI 30/70 price lines, and clears stale series on empty OHLC data', () => {
    interface FakeSeries {
      kind: unknown;
      options: Record<string, unknown>;
      data: unknown[];
      priceLines: Array<Record<string, unknown>>;
      setData: ReturnType<typeof vi.fn>;
      applyOptions: ReturnType<typeof vi.fn>;
      createPriceLine: ReturnType<typeof vi.fn>;
    }
    const createdSeries: FakeSeries[] = [];
    const createdPanes: Array<{
      series: FakeSeries[];
      addSeries: ReturnType<typeof vi.fn>;
      setStretchFactor: ReturnType<typeof vi.fn>;
      getSeries: ReturnType<typeof vi.fn>;
    }> = [];
    const createFakeSeries = (kind: unknown, options: Record<string, unknown>): FakeSeries => {
      const s: FakeSeries = {
        kind,
        options,
        data: [],
        priceLines: [],
        setData: vi.fn((d: unknown[]) => { s.data = d; }),
        applyOptions: vi.fn((patch: Record<string, unknown>) => { Object.assign(s.options, patch); }),
        createPriceLine: vi.fn((line: Record<string, unknown>) => { s.priceLines.push(line); return line; }),
      };
      createdSeries.push(s);
      return s;
    };
    const fakeChart = {
      addPane: vi.fn(() => {
        const pane = {
          series: [] as FakeSeries[],
          addSeries: vi.fn((kind: unknown, options: Record<string, unknown>) => {
            const s = createFakeSeries(kind, options);
            pane.series.push(s);
            return s;
          }),
          setStretchFactor: vi.fn(),
          getSeries: vi.fn(() => pane.series),
        };
        createdPanes.push(pane);
        return pane;
      }),
      panes: vi.fn(() => [{ getSeries: () => [] }, ...createdPanes]),
      removePane: vi.fn(),
      addSeries: vi.fn((kind: unknown, options: Record<string, unknown>) => createFakeSeries(kind, options)),
      removeSeries: vi.fn((target: FakeSeries) => {
        for (const pane of createdPanes) {
          pane.series = pane.series.filter((s) => s !== target);
        }
      }),
    };

    let deferredMacdCallback: ((res: { macd: number[]; signal: number[]; histogram: number[] }) => void) | null = null;
    fixture.workerManagerOverride = {
      calculateRSI: (prices: number[], period: number, cb: (r: number[]) => void) => {
        cb(processWorkerMessage({ type: 'rsi', requestId: 'r', data: { prices, period } }).result as number[]);
      },
      calculateMACD: (
        prices: number[],
        fastPeriod: number,
        slowPeriod: number,
        signalPeriod: number,
        cb: (r: { macd: number[]; signal: number[]; histogram: number[] }) => void,
      ) => {
        deferredMacdCallback = cb;
        cb(processWorkerMessage({
          type: 'macd',
          requestId: 'm',
          data: { prices, fastPeriod, slowPeriod, signalPeriod },
        }).result as { macd: number[]; signal: number[]; histogram: number[] });
      },
    };

    const manager = new IndicatorManager();
    manager.setChart(fakeChart as never);
    const bars = Array.from({ length: 10 }, (_, idx) => ({
      time: (1000 + idx * 60) as never,
      open: 100 + idx,
      high: 102 + idx,
      low: 99 + idx,
      close: idx % 3 === 0 ? 100 + idx : 103 + idx,
    }));
    manager.setOHLCData(bars);

    manager.addIndicator({
      id: 'rsi-test',
      name: 'RSI',
      type: 'rsi',
      parameters: { period: 3 },
      visible: true,
    });
    const rsiSeries = createdSeries.find((s) => s.options.title === 'RSI');
    expect(rsiSeries?.priceLines).toEqual([
      expect.objectContaining({ price: 70, lineStyle: LineStyle.Dashed, title: '70', axisLabelVisible: true }),
      expect.objectContaining({ price: 30, lineStyle: LineStyle.Dashed, title: '30', axisLabelVisible: true }),
    ]);

    manager.addIndicator({
      id: 'macd-test',
      name: 'MACD',
      type: 'macd',
      parameters: { fast: 3, slow: 5, signal: 3 },
      visible: true,
    });
    const macdPane = createdPanes[1];
    expect(macdPane.series).toHaveLength(3);
    expect(macdPane.series.map((s) => s.kind)).toEqual([HistogramSeries, LineSeries, LineSeries]);
    const histSeries = macdPane.series[0];
    const mainSeries = macdPane.series[1];
    const sigSeries = macdPane.series[2];
    expect(mainSeries.data.length).toBeGreaterThan(0);
    expect(sigSeries.data.length).toBeGreaterThan(0);
    expect(histSeries.data.length).toBeGreaterThan(0);

    const lastBarTime = Number(bars[bars.length - 1].time);
    const readoutLabels = manager.getReadoutAt(lastBarTime).map((r) => r.label);
    expect(readoutLabels).toEqual(['RSI', 'MACD', 'MACD Signal', 'MACD Histogram']);

    manager.toggleIndicatorVisibility('macd-test');
    expect(mainSeries.options.visible).toBe(false);
    expect(sigSeries.options.visible).toBe(false);
    expect(histSeries.options.visible).toBe(false);

    // Clearing OHLC data must clear series data, cached readouts, and invalidate stale callbacks
    const staleCallback = deferredMacdCallback;
    manager.setOHLCData([]);
    expect(mainSeries.data).toEqual([]);
    expect(sigSeries.data).toEqual([]);
    expect(histSeries.data).toEqual([]);
    expect(manager.getReadoutAt(lastBarTime)).toEqual([]);

    staleCallback?.({ macd: [1, 2], signal: [1, 1], histogram: [0, 1] });
    expect(mainSeries.data).toEqual([]);

    manager.removeIndicator('macd-test');
    expect(fakeChart.removeSeries).toHaveBeenCalledWith(mainSeries);
    expect(fakeChart.removeSeries).toHaveBeenCalledWith(sigSeries);
    expect(fakeChart.removeSeries).toHaveBeenCalledWith(histSeries);
  });

  it('forwards indicator styles, appliedPrice, colors, window, and visibility when loading a chart template', () => {
    const addLocalIndicator = vi.fn(() => true);
    const clearAll = vi.fn();
    const persistCurrentIndicators = vi.fn();
    const refreshCurrentIndicators = vi.fn();
    const noop = vi.fn();

    const { result } = renderHook(() => useTradingChartContextMenuController({
      activeChartSourceId: 'tpl-chart',
      activeTimeframe: 'M1',
      addLocalIndicator,
      applyChartTypeInPlace: () => true,
      chartSettingsRef: { current: defaultChartProperties },
      clearLocalIndicators: noop,
      loadHistory: async () => undefined,
      localIndicatorManager: { clearAll } as unknown as IndicatorManager,
      persistCurrentIndicators,
      prevTimeframeRef: { current: 'M1' },
      refreshCurrentIndicators,
      setCtxAutoScroll: noop,
      setCtxMenu: noop,
      setCtxShowTradeHistory: noop,
      setCtxShowTradeHistoryLine: noop,
      setCtxShowTradeLevels: noop,
      setLocalChartType: noop,
      setTemplateDialogMode: noop,
      setTemplateDialogOpen: noop,
      symbol: 'EURUSD',
      timeframe: 'M1',
    }));

    const template: ChartTemplate = {
      id: 'tpl-1',
      name: 'Styled Template',
      chartType: 'candlestick',
      timeframe: 'H1',
      showGrid: true,
      gridType: 'mt5',
      gridLineStyle: 'dashed',
      showVolumes: false,
      indicators: [
        {
          id: 'bb-custom',
          name: 'Bollinger Bands',
          type: 'bb',
          parameters: { period: 25, stdDev: 2.5 },
          visible: false,
          color: '#112233',
          upperColor: '#445566',
          lowerColor: '#778899',
          lineWidth: 3,
          lineStyle: 'dashed',
          appliedPrice: 'ohlc4',
          window: 'overlay',
        },
      ],
      drawingTools: [],
      colors: {
        background: '#000000',
        grid: '#222222',
        candle: { up: '#00ff00', down: '#ff0000', border: '#00ff00' },
        volume: { up: '#00ff00', down: '#ff0000' },
      },
      createdAt: 1,
    };

    act(() => result.current.handleLoadTemplate(template));

    expect(clearAll).toHaveBeenCalledOnce();
    expect(addLocalIndicator).toHaveBeenCalledExactlyOnceWith({
      id: 'bb-custom',
      name: 'Bollinger Bands',
      indicatorType: 'bb',
      params: { period: 25, stdDev: 2.5 },
      visible: false,
      color: '#112233',
      upperColor: '#445566',
      lowerColor: '#778899',
      lineWidth: 3,
      lineStyle: 'dashed',
      appliedPrice: 'ohlc4',
      window: 'overlay',
    });
    expect(refreshCurrentIndicators).toHaveBeenCalledOnce();
    expect(persistCurrentIndicators).toHaveBeenCalledOnce();
  });
});
