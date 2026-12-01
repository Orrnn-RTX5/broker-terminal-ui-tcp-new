// @vitest-environment jsdom
/* Copyright (c) 2026 Orrnn */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi } from 'lightweight-charts';
import { ChartContextMenu } from '../components/ChartContextMenu';
import { IndicatorNavigator } from '../components/IndicatorNavigator';
import { ChartIndicatorLegend } from '../features/trading-chart/presentation/ChartIndicatorLegend';
import { compileOrrnnSource } from '../features/orrnn-editor/orrnnCompilerCore';
import {
  buildBuiltInIndicatorDialogModel,
  formatIndicatorLegendLabel,
} from './builtinIndicatorMeta';
import { IndicatorManager, registerChartIndicatorBridge } from './indicatorManager';

const workerMocks = vi.hoisted(() => ({
  calculateSMA: vi.fn((prices: number[], _period: number, cb: (vals: number[]) => void) => {
    cb(prices.map((p) => p));
  }),
  calculateEMA: vi.fn((prices: number[], _period: number, cb: (vals: number[]) => void) => {
    cb(prices.map((p) => p));
  }),
  calculateRSI: vi.fn((prices: number[], _period: number, cb: (vals: number[]) => void) => {
    cb(prices.map(() => 55));
  }),
  calculateBollinger: vi.fn(
    (
      prices: number[],
      _period: number,
      _stdDev: number,
      cb: (res: { middle: number[]; upper: number[]; lower: number[] }) => void,
    ) => {
      cb({
        middle: prices.map((p) => p),
        upper: prices.map((p) => p + 1),
        lower: prices.map((p) => p - 1),
      });
    },
  ),
  calculateMACD: vi.fn(
    (
      prices: number[],
      _fast: number,
      _slow: number,
      _signal: number,
      cb: (res: { macd: number[]; signal: number[]; histogram: number[] }) => void,
    ) => {
      cb({
        macd: prices.map(() => 0.5),
        signal: prices.map(() => 0.4),
        histogram: prices.map(() => 0.1),
      });
    },
  ),
}));

vi.mock('./aggregationWorkerManager', () => ({
  getWorkerManager: () => workerMocks,
}));

function createMockChart(): {
  chart: IChartApi;
  seriesMocks: Array<{
    applyOptions: ReturnType<typeof vi.fn>;
    setData: ReturnType<typeof vi.fn>;
    createPriceLine: ReturnType<typeof vi.fn>;
    removePriceLine: ReturnType<typeof vi.fn>;
    priceLines: Array<{ applyOptions: ReturnType<typeof vi.fn>; options: Record<string, unknown> }>;
  }>;
} {
  const seriesMocks: Array<{
    applyOptions: ReturnType<typeof vi.fn>;
    setData: ReturnType<typeof vi.fn>;
    createPriceLine: ReturnType<typeof vi.fn>;
    removePriceLine: ReturnType<typeof vi.fn>;
    priceLines: Array<{ applyOptions: ReturnType<typeof vi.fn>; options: Record<string, unknown> }>;
  }> = [];
  const chart = {
    addSeries: vi.fn(() => {
      const priceLines: Array<{ applyOptions: ReturnType<typeof vi.fn>; options: Record<string, unknown> }> = [];
      const api = {
        applyOptions: vi.fn(),
        setData: vi.fn(),
        createPriceLine: vi.fn((opts: Record<string, unknown>) => {
          const line = { applyOptions: vi.fn(), options: opts };
          priceLines.push(line);
          return line;
        }),
        removePriceLine: vi.fn(),
        priceLines,
      };
      seriesMocks.push(api);
      return api;
    }),
    removeSeries: vi.fn(),
  } as unknown as IChartApi;
  return { chart, seriesMocks };
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('Built-in indicator inputs metadata & IndicatorManager updates', () => {
  it('builds schemas for all supported built-ins and normalizes Bollinger deviation alias', () => {
    const bbModel = buildBuiltInIndicatorDialogModel({
      id: 'bb-1',
      type: 'bb',
      name: 'Bollinger Bands',
      parameters: { period: 25, deviation: 2.5 },
    });
    expect(bbModel).not.toBeNull();
    expect(bbModel?.initialValues).toEqual({ period: 25, stdDev: 2.5, source: 'close', shift: 0 });
    expect(bbModel?.visualSchema.plots.map((p) => p.id)).toEqual(['plot_0', 'upper', 'lower']);
    expect(formatIndicatorLegendLabel('Moving Average', { type: 'EMA', period: 50, source: 'close', shift: 0 })).toBe(
      'Moving Average (EMA, 50)',
    );
    expect(formatIndicatorLegendLabel('Moving Average', { type: 'SMA', period: 20, source: 'hlc3', shift: 2 })).toBe(
      'Moving Average (SMA, 20, hlc3)',
    );
  });

  it('recalculates MA with SMA/EMA/SMMA/LWMA methods, source, and bar shift, updates series styles, and gates visibility by timeframe', () => {
    const manager = new IndicatorManager();
    const { chart, seriesMocks } = createMockChart();
    manager.setChart(chart);
    manager.setOHLCData([
      { time: 100 as never, open: 1, high: 4, low: 1, close: 1.5 },
      { time: 200 as never, open: 2, high: 5, low: 2, close: 2.5 },
      { time: 300 as never, open: 3, high: 6, low: 3, close: 3.5 },
    ]);

    manager.addIndicator({
      id: 'ma-1',
      name: 'Moving Average',
      type: 'ma',
      parameters: { type: 'SMA', period: 20 },
      visible: true,
    });
    expect(workerMocks.calculateSMA).toHaveBeenCalledWith([1.5, 2.5, 3.5], 20, expect.any(Function));

    manager.updateIndicator(
      'ma-1',
      { type: 'EMA', period: 9, source: 'hl2', shift: 1 },
      {
        visible: true,
        styleOverrides: {
          plot_0: {
            color: 'token:profit',
            lineWidth: 3,
            visible: true,
            lineStyle: 'dashed',
          },
        },
        visibleTimeframes: ['H1', 'H4'],
      },
    );

    // hl2 = (high + low) / 2 -> [2.5, 3.5, 4.5]
    expect(workerMocks.calculateEMA).toHaveBeenCalledWith([2.5, 3.5, 4.5], 9, expect.any(Function));
    expect(seriesMocks[0].setData).toHaveBeenLastCalledWith([
      { time: 200, value: 2.5 },
      { time: 300, value: 3.5 },
      { time: 400, value: 4.5 },
    ]);
    expect(seriesMocks[0].applyOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        lineWidth: 3,
        visible: true,
      }),
    );

    // SMMA and LWMA methods compute directly and respect shift & source
    manager.updateIndicator('ma-1', { type: 'LWMA', period: 2, source: 'close', shift: 0 });
    expect(seriesMocks[0].setData).toHaveBeenLastCalledWith([
      { time: 200, value: (1.5 * 1 + 2.5 * 2) / 3 },
      { time: 300, value: (2.5 * 1 + 3.5 * 2) / 3 },
    ]);

    manager.setActiveTimeframe('M1');
    expect(seriesMocks[0].applyOptions).toHaveBeenLastCalledWith({ visible: false });

    manager.setActiveTimeframe('H1');
    expect(seriesMocks[0].applyOptions).toHaveBeenLastCalledWith({ visible: true });
  });

  it('renders RSI Overbought/Oversold level lines and MACD main, Signal, and Histogram series', () => {
    const manager = new IndicatorManager();
    const { chart, seriesMocks } = createMockChart();
    manager.setChart(chart);
    manager.setOHLCData([
      { time: 100 as never, open: 10, high: 12, low: 9, close: 11 },
      { time: 200 as never, open: 11, high: 13, low: 10, close: 12 },
    ]);

    manager.addIndicator({
      id: 'rsi-1',
      name: 'RSI',
      type: 'rsi',
      parameters: { period: 14, overbought: 75, oversold: 25 },
      visible: true,
    });
    const rsiSeries = seriesMocks[0];
    expect(rsiSeries.createPriceLine).toHaveBeenCalledTimes(2);
    expect(rsiSeries.priceLines[0].options.price).toBe(75);
    expect(rsiSeries.priceLines[1].options.price).toBe(25);

    manager.updateIndicator(
      'rsi-1',
      { period: 10, overbought: 80, oversold: 20 },
      {
        styleOverrides: {
          hline_overbought: { color: 'token:tv_purple', lineWidth: 2, visible: true, lineStyle: 'solid' },
          hline_oversold: { color: 'token:tv_aqua', lineWidth: 1, visible: false, lineStyle: 'dotted' },
        },
      },
    );
    expect(rsiSeries.priceLines[0].applyOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ price: 80, lineVisible: true, lineWidth: 2 }),
    );
    expect(rsiSeries.priceLines[1].applyOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ price: 20, lineVisible: false }),
    );

    manager.addIndicator({
      id: 'macd-1',
      name: 'MACD',
      type: 'macd',
      parameters: { fast: 12, slow: 26, signal: 9, source: 'close' },
      visible: true,
    });
    // MACD adds 3 series: histogram, main MACD line, and Signal line
    expect(seriesMocks).toHaveLength(4);
    expect(seriesMocks[1].setData).toHaveBeenCalledWith([
      { time: 100, value: 0.1 },
      { time: 200, value: 0.1 },
    ]);
    expect(seriesMocks[2].setData).toHaveBeenCalledWith([
      { time: 100, value: 0.5 },
      { time: 200, value: 0.5 },
    ]);
    expect(seriesMocks[3].setData).toHaveBeenCalledWith([
      { time: 100, value: 0.4 },
      { time: 200, value: 0.4 },
    ]);

    manager.removeIndicator('macd-1');
    expect((chart.removeSeries as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(3);
  });
});

describe('ChartIndicatorLegend interaction contract', () => {
  it('renders pills with Settings, Hide/Show, Remove actions, double-click edit, autoPosition, and drag handle reset', () => {
    const onEdit = vi.fn();
    const onToggle = vi.fn();
    const onRemove = vi.fn();

    const indicators = [
      { id: 'ma-1', name: 'Moving Average', type: 'ma', parameters: { type: 'SMA', period: 20 }, visible: true },
      { id: 'rsi-1', name: 'RSI', type: 'rsi', parameters: { period: 14, paneIndex: 1 }, visible: true },
      { id: 'macd-1', name: 'MACD', type: 'macd', parameters: { fast: 12, slow: 26, signal: 9 }, visible: false },
      { id: 'orrnn-1', name: 'Supertrend', type: 'orrnn', parameters: { len: 10, mult: 3 }, visible: true },
    ];

    render(
      <ChartIndicatorLegend
        indicators={indicators}
        hasTopHud
        autoPosition={{ left: 8, top: 82 }}
        onEditIndicator={onEdit}
        onToggleIndicator={onToggle}
        onRemoveIndicator={onRemove}
      />,
    );

    const legendEl = screen.getByTestId('chart-indicator-legend');
    expect(legendEl.style.top).toBe('82px');
    expect(legendEl.style.left).toBe('8px');
    expect(screen.getByTestId('chart-indicator-legend-drag')).toBeInTheDocument();

    expect(screen.getByText('Moving Average (SMA, 20)')).toBeInTheDocument();
    expect(screen.getByText('RSI (14)')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('chart-indicator-settings-ma-1'));
    expect(onEdit).toHaveBeenCalledWith('ma-1', 'ma');

    fireEvent.doubleClick(screen.getByTestId('chart-indicator-edit-label-rsi-1'));
    expect(onEdit).toHaveBeenCalledWith('rsi-1', 'rsi');

    fireEvent.click(screen.getByTestId('chart-indicator-toggle-macd-1'));
    expect(onToggle).toHaveBeenCalledWith('macd-1', 'macd');

    fireEvent.click(screen.getByTestId('chart-indicator-remove-orrnn-1'));
    expect(onRemove).toHaveBeenCalledWith('orrnn-1', 'orrnn');

    // Collapse & expand legend when > 3 indicators (drag handle remains available when collapsed)
    fireEvent.click(screen.getByTestId('chart-indicator-legend-collapse'));
    expect(screen.queryByTestId('chart-indicator-pill-ma-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('chart-indicator-legend-drag')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('chart-indicator-legend-collapse'));
    expect(screen.getByTestId('chart-indicator-pill-ma-1')).toBeInTheDocument();
  });

  it('keeps remove clicks functional after pointerDown and resets custom dragged position after all indicators close', () => {
    const onRemove = vi.fn();
    const initial = [
      { id: 'ppo-1', name: 'Percentage Price Oscillator', type: 'orrnn', parameters: { paneIndex: 1 }, visible: true },
    ];

    const { rerender } = render(
      <ChartIndicatorLegend
        indicators={initial}
        hasTopHud
        autoPosition={{ left: 6, top: 82 }}
        onRemoveIndicator={onRemove}
      />,
    );

    const grip = screen.getByTestId('chart-indicator-legend-drag');
    fireEvent.pointerDown(grip, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 60, clientY: 90 });
    fireEvent.pointerUp(window);

    expect(screen.getByTestId('chart-indicator-legend').style.top).not.toBe('82px');

    const removeBtn = screen.getByTestId('chart-indicator-remove-ppo-1');
    fireEvent.pointerDown(removeBtn, { button: 0, clientX: 120, clientY: 90 });
    fireEvent.mouseDown(removeBtn, { button: 0, clientX: 120, clientY: 90 });
    fireEvent.click(removeBtn);
    expect(onRemove).toHaveBeenCalledWith('ppo-1', 'orrnn');

    rerender(
      <ChartIndicatorLegend
        indicators={[]}
        hasTopHud
        autoPosition={{ left: 6, top: 82 }}
        onRemoveIndicator={onRemove}
      />,
    );
    expect(screen.queryByTestId('chart-indicator-legend')).not.toBeInTheDocument();

    rerender(
      <ChartIndicatorLegend
        indicators={initial}
        hasTopHud
        autoPosition={{ left: 6, top: 82 }}
        onRemoveIndicator={onRemove}
      />,
    );
    expect(screen.getByTestId('chart-indicator-legend').style.top).toBe('82px');
  });
});

describe('IndicatorNavigator Configure & Active Settings flows', () => {
  it('configures built-in Moving Average inputs before adding via Configure button', () => {
    const onAddIndicator = vi.fn();
    render(
      <IndicatorNavigator
        isOpen
        initialCategory="Trend"
        onClose={vi.fn()}
        onAddIndicator={onAddIndicator}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Configure Moving Average' }));
    const propsDialog = screen.getByTestId('orrnn-indicator-inputs-dialog');
    expect(propsDialog).toBeInTheDocument();

    fireEvent.change(within(propsDialog).getByLabelText('Method'), { target: { value: 'EMA' } });
    fireEvent.change(within(propsDialog).getByLabelText('Period'), { target: { value: '50' } });
    fireEvent.click(within(propsDialog).getByTestId('indicator-props-tab-style'));
    fireEvent.change(within(propsDialog).getByTestId('indicator-style-color-plot_0'), {
      target: { value: 'token:tv_green' },
    });

    fireEvent.click(within(propsDialog).getByRole('button', { name: 'Apply' }));

    expect(onAddIndicator).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Moving Average',
      category: 'Trend',
      parameters: expect.objectContaining({ type: 'EMA', period: 50, source: 'close', shift: 0 }),
      visible: true,
      styleOverrides: expect.objectContaining({
        plot_0: expect.objectContaining({ color: 'token:tv_green' }),
      }),
    }));
  });

  it('edits active built-in and OrrnnScript indicators from Active on Chart Settings button', async () => {
    let builtInList = [
      { id: 'rsi-1', name: 'RSI', type: 'rsi', parameters: { period: 14 }, visible: true },
    ];
    const compiled = compileOrrnnSource(`//@orrnn=1
indicator("Demo Custom", overlay = true)
let len = input.int(10, title = "Length", min = 1, max = 200)
plot(ta.sma(close, len), title = "Line")
`, { scriptId: 'demo-custom' });

    let orrnnEntry = {
      instanceId: 'orrnn-inst-1',
      scriptId: 'demo-custom',
      title: 'Demo Custom',
      manifest: compiled.manifest!,
      visualSchema: compiled.visualSchema,
      overlay: true,
      paneIndex: 0,
      visible: true,
      inputs: { len: 10 },
      outputs: null,
      lastElapsedMs: 1,
    };

    const updateBuiltInIndicator = vi.fn((id: string, params: Record<string, unknown>) => {
      builtInList = builtInList.map((item) =>
        item.id === id ? { ...item, parameters: { ...item.parameters, ...params } } : item,
      );
    });
    const updateOrrnnIndicator = vi.fn(async (_id: string, inputs: Record<string, number | boolean | string>) => {
      orrnnEntry = { ...orrnnEntry, inputs: { ...orrnnEntry.inputs, ...inputs } };
      return orrnnEntry;
    });

    const unregister = registerChartIndicatorBridge({
      contextId: 'chart-edit-1',
      getSymbol: () => 'EURUSD',
      getTimeframe: () => 'M15',
      getIndicatorManager: () => ({
        getIndicators: () => builtInList,
        removeIndicator: vi.fn(),
        updateIndicator: updateBuiltInIndicator,
      } as never),
      getOrrnnHost: () => ({
        getIndicators: () => [orrnnEntry],
        getIndicator: (id: string) => (id === orrnnEntry.instanceId ? orrnnEntry : undefined),
        updateIndicator: updateOrrnnIndicator,
        updateIndicatorAppearance: vi.fn(),
        subscribe: () => () => {},
      } as never),
      updateBuiltInIndicator,
    });

    render(
      <IndicatorNavigator
        isOpen
        targetContextId="chart-edit-1"
        onClose={vi.fn()}
        onAddIndicator={vi.fn()}
      />,
    );

    // Edit active RSI
    fireEvent.click(screen.getByRole('button', { name: 'Settings RSI' }));
    let propsDialog = screen.getByTestId('orrnn-indicator-inputs-dialog');
    fireEvent.change(within(propsDialog).getByLabelText('Period'), { target: { value: '21' } });
    fireEvent.click(within(propsDialog).getByRole('button', { name: 'Apply' }));

    expect(updateBuiltInIndicator).toHaveBeenCalledWith(
      'rsi-1',
      expect.objectContaining({ period: 21, source: 'close', overbought: 70, oversold: 30 }),
      expect.objectContaining({ visible: true }),
    );

    // Edit active OrrnnScript indicator
    fireEvent.click(screen.getByRole('button', { name: 'Settings Demo Custom' }));
    propsDialog = screen.getByTestId('orrnn-indicator-inputs-dialog');
    fireEvent.change(within(propsDialog).getByLabelText('Length'), { target: { value: '34' } });
    await act(async () => {
      fireEvent.click(within(propsDialog).getByRole('button', { name: 'Apply' }));
    });

    await waitFor(() => {
      expect(updateOrrnnIndicator).toHaveBeenCalledWith(
        'orrnn-inst-1',
        { len: 34 },
        true,
        expect.any(Object),
      );
    });

    unregister();
  });
});

describe('ChartContextMenu indicator inputs wiring', () => {
  it('opens configure dialog on quick indicator click and edits active indicator from submenu', async () => {
    const onAddIndicator = vi.fn();
    const onConfigureAddIndicator = vi.fn();
    const onEditIndicator = vi.fn();

    render(
      <ChartContextMenu
        visible
        x={20}
        y={20}
        symbol="EURUSD"
        currentChartType="candlestick"
        currentTimeframe="H1"
        onChangeChartType={vi.fn()}
        onChangeTimeframe={vi.fn()}
        onToggleOneClickTrading={vi.fn()}
        onToggleGrid={vi.fn()}
        onToggleVolumes={vi.fn()}
        onToggleAutoScroll={vi.fn()}
        onOpenProperties={vi.fn()}
        onSaveAsPicture={vi.fn()}
        onPrintChart={vi.fn()}
        onRefresh={vi.fn()}
        onOpenZoomControls={vi.fn()}
        onDeleteIndicators={vi.fn()}
        onOpenNewOrder={vi.fn()}
        onOpenDOM={vi.fn()}
        onOpenTemplateDialog={vi.fn()}
        onAddIndicator={onAddIndicator}
        onConfigureAddIndicator={onConfigureAddIndicator}
        onEditIndicator={onEditIndicator}
        currentIndicators={[
          { id: 'rsi-1', name: 'RSI', type: 'rsi', parameters: { period: 14 }, visible: true },
        ]}
        targetContextId="chart-ctx-1"
        onClose={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(screen.getByText('Indicator List').closest('[role="menuitem"]')!);

    await waitFor(() => {
      expect(screen.getByText('RSI (14) — Settings...')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('RSI (14) — Settings...'));
    await waitFor(() => {
      expect(onEditIndicator).toHaveBeenCalledWith('rsi-1', 'rsi');
    });

    fireEvent.click(screen.getByText('Moving Average (SMA)'));
    await waitFor(() => {
      expect(onConfigureAddIndicator).toHaveBeenCalledWith(expect.objectContaining({
        name: 'Moving Average (SMA)',
        indicatorType: 'sma',
      }));
    });
  });

  it('enforces STEP-10 zero hex/rgb/font-face and zero third-party branding on new UI modules', () => {
    const hexPattern = new RegExp('#[0-9a-fA-F]{3,8}\\b');
    const rgbPattern = new RegExp('\\brgba?\\s*\\(', 'i');
    const fontFacePattern = new RegExp('@' + 'font-face\\b', 'i');
    const brandingPattern = new RegExp('\\b(M' + 'T5|Meta' + 'Trader|E' + 'A|E' + 'As|Exp' + 'ert|Pi' + 'ne)\\b');

    const checkedFiles = [
      'src/services/builtinIndicatorMeta.ts',
      'src/hooks/useIndicatorPropertiesEditor.ts',
      'src/components/IndicatorPropertiesModalHost.tsx',
      'src/features/trading-chart/presentation/ChartIndicatorLegend.tsx',
    ];
    for (const rel of checkedFiles) {
      const content = readFileSync(resolve(process.cwd(), rel), 'utf8');
      expect(content, `${rel} hex check`).not.toMatch(hexPattern);
      expect(content, `${rel} rgb check`).not.toMatch(rgbPattern);
      expect(content, `${rel} font-face check`).not.toMatch(fontFacePattern);
      expect(content, `${rel} branding check`).not.toMatch(brandingPattern);
    }

    const navContent = readFileSync(resolve(process.cwd(), 'src/components/IndicatorNavigator.tsx'), 'utf8');
    expect(navContent).not.toMatch(brandingPattern);
  });
});
