// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SymbolMarketStatusState } from '../../../hooks/useSymbolMarketStatus';
import { commandBus } from '../../../services/commandBus';
import type { IndicatorManager } from '../../../services/indicatorManager';
import {
  defaultChartProperties,
  getChartPropertiesForSymbol,
  getPresetSchemeColors,
  useChartSettingsStore,
} from '../../../store/useChartSettingsStore';
import {
  DEFAULT_TEMPLATE_COLORS,
  useTemplateStore,
  type ChartTemplate,
} from '../../../store/useTemplateStore';
import type { TradingViewChartTheme } from '../../../types/chart';
import { TradingChartView } from '../presentation/TradingChartView';
import {
  resolveTemplateChartColorSettings,
  useTradingChartContextMenuController,
  useTradingChartContextMenuState,
} from './useTradingChartContextMenu';

vi.mock('../../../components/OneClickTrading', () => ({ OneClickTrading: () => null }));
vi.mock('../../../components/ChartSymbolDropdown', () => ({
  ChartSymbolTrigger: ({ symbol }: { symbol: string }) => <span>{symbol}</span>,
}));
vi.mock('../../../components/dialogs/ChartBackgroundImageDialog', () => ({
  ChartBackgroundImageDialog: () => null,
}));
vi.mock('../../../components/DrawingContextMenu', () => ({ DrawingContextMenu: () => null }));

const makeChartTheme = (): TradingViewChartTheme => ({
  background: '#fafbfc',
  text: '#111827',
  axisText: '#334155',
  gridVertical: 'rgba(100, 116, 139, 0.05)',
  gridHorizontal: 'rgba(100, 116, 139, 0.05)',
  scaleBorder: '#cbd5e1',
  crosshair: '#64748b',
  candleUp: '#2563eb',
  candleDown: '#dc2626',
  barUp: '#2563eb',
  barDown: '#dc2626',
  wickUp: '#2563eb',
  wickDown: '#dc2626',
  line: '#2563eb',
  areaTop: 'rgba(37, 99, 235, 0.16)',
  areaBottom: 'rgba(37, 99, 235, 0)',
  areaUpLine: '#2563eb',
  areaUpTop: 'rgba(37, 99, 235, 0.16)',
  areaUpBottom: 'rgba(37, 99, 235, 0)',
  areaDownLine: '#dc2626',
  areaDownTop: 'rgba(220, 38, 38, 0.16)',
  areaDownBottom: 'rgba(220, 38, 38, 0)',
  volumeUp: 'rgba(37, 99, 235, 0.5)',
  volumeDown: 'rgba(220, 38, 38, 0.5)',
  volumeLineUp: '#2563eb',
  volumeLineDown: '#dc2626',
});

const makeMarketStatus = (): SymbolMarketStatusState => ({
  status: 'open',
  label: 'Open',
  isOpen: true,
  isTradeBlocked: false,
  loading: false,
  error: null,
  refreshedAt: null,
});

const initialTemplates = useTemplateStore.getState().templates;
const initialSettingsState = useChartSettingsStore.getState();

beforeEach(() => {
  useChartSettingsStore.setState({
    ...initialSettingsState,
    globalProperties: { ...defaultChartProperties, colors: { ...defaultChartProperties.colors } },
    symbolProperties: {},
    activeColorSymbol: null,
  });
});

afterEach(() => {
  cleanup();
  useTemplateStore.setState({ templates: initialTemplates });
  useChartSettingsStore.setState({
    ...initialSettingsState,
    globalProperties: { ...defaultChartProperties, colors: { ...defaultChartProperties.colors } },
    symbolProperties: {},
    activeColorSymbol: null,
  });
  vi.restoreAllMocks();
});

describe('chart template switching', () => {
  it('wires right-click Templates submenu items in TradingChartView to handleLoadTemplate and highlights active template', async () => {
    const rajTemplate: ChartTemplate = {
      id: 'tpl-raj',
      name: 'raj',
      chartType: 'line',
      timeframe: 'M15',
      showGrid: false,
      gridType: 'square',
      gridLineStyle: 'solid',
      showVolumes: true,
      indicators: [],
      drawingTools: [],
      colors: DEFAULT_TEMPLATE_COLORS,
      createdAt: 100,
      isDefault: false,
    };
    const jasurTemplate: ChartTemplate = {
      id: 'tpl-jasur',
      name: 'jasur',
      chartType: 'bar',
      timeframe: 'H1',
      showGrid: true,
      gridType: 'mt5',
      gridLineStyle: 'dashed',
      showVolumes: false,
      indicators: [],
      drawingTools: [],
      colors: DEFAULT_TEMPLATE_COLORS,
      createdAt: 200,
      isDefault: false,
    };

    useTemplateStore.setState({
      templates: [initialTemplates[0], rajTemplate, jasurTemplate],
    });

    const handleLoadTemplate = vi.fn();
    const closeCtxMenu = vi.fn();

    render(
      <TradingChartView
        activeChartSourceId="trading-chart:chart-1"
        activeTemplateId="tpl-jasur"
        activeTimeframe="M1"
        addLocalIndicator={() => true}
        bindDrawingManagerToChart={() => true}
        centerRef={createRef<HTMLDivElement>()}
        chartSettings={{ ...defaultChartProperties, colors: { ...defaultChartProperties.colors } }}
        chartTheme={makeChartTheme()}
        closeCtxMenu={closeCtxMenu}
        containerRef={createRef<HTMLDivElement>()}
        ctxAutoScroll={true}
        ctxMenu={{ visible: true, x: 100, y: 100 }}
        ctxShowTradeHistory={true}
        ctxShowTradeHistoryLine={true}
        ctxShowTradeLevels={true}
        currentIndicators={[]}
        drawingRuntimeContextRef={{
          current: { contextId: 'trading-chart:chart-1', symbol: 'BTCUSD', timeframe: 'M1' },
        }}
        handleContextMenu={() => undefined}
        handleCtxChartTypeChange={() => undefined}
        handleCtxGridTypeChange={() => undefined}
        handleCtxGridLineStyleChange={() => undefined}
        handleCtxDeleteIndicators={() => undefined}
        handleCtxOpenDOM={() => undefined}
        handleCtxOpenNewOrder={() => undefined}
        handleCtxOpenProperties={() => undefined}
        handleCtxRefresh={() => undefined}
        handleCtxSaveAsPicture={() => undefined}
        handleCtxTimeframeChange={() => undefined}
        handleCtxToggleAutoScroll={() => undefined}
        handleCtxToggleGrid={() => undefined}
        handleCtxToggleOHLC={() => undefined}
        handleCtxToggleTradeHistory={() => undefined}
        handleCtxToggleTradeHistoryLine={() => undefined}
        handleCtxToggleTradeLevels={() => undefined}
        handleCtxToggleVolumes={() => undefined}
        handleCtxZoomIn={() => undefined}
        handleCtxZoomOut={() => undefined}
        handleLoadTemplate={handleLoadTemplate}
        handleOpenTemplateDialog={() => undefined}
        horizLineRef={createRef<HTMLDivElement>()}
        initialLivePriceOverlayColors={{
          lineColor: '#778899',
          badgeBackground: '#778899',
          badgeTextColor: '#ffffff',
        }}
        isActive={true}
        isAdvancedUntitledLight={true}
        livePriceBadgeRef={createRef<HTMLDivElement>()}
        livePriceCountdownRef={createRef<HTMLSpanElement>()}
        livePriceLineRef={createRef<HTMLDivElement>()}
        livePriceValueRef={createRef<HTMLSpanElement>()}
        loadingMessageIdx={0}
        loadingMessages={[]}
        loadingPhase="hidden"
        retainedPublicChartSurface={false}
        localChartType="candlestick"
        marketStatus={makeMarketStatus()}
        ohlcCloseRef={createRef<HTMLSpanElement>()}
        ohlcHighRef={createRef<HTMLSpanElement>()}
        ohlcLowRef={createRef<HTMLSpanElement>()}
        ohlcOpenRef={createRef<HTMLSpanElement>()}
        overlayRef={createRef<HTMLDivElement>()}
        panelId="chart-1"
        priceLabelRef={createRef<HTMLDivElement>()}
        setTemplateDialogOpen={() => undefined}
        setTextInputOverlay={() => undefined}
        setTextInputValue={() => undefined}
        showOneClick={true}
        symbol="BTCUSD"
        templateDialogMode="load"
        templateDialogOpen={false}
        textInputOverlay={null}
        textInputValue=""
        timeframe="M1"
        timeLabelRef={createRef<HTMLDivElement>()}
        toggleOneClickTrading={() => undefined}
        tradeAllowed={true}
        tr={(text) => text}
        useEnterpriseLightChartPalette={true}
        vertLineRef={createRef<HTMLDivElement>()}
      />,
    );

    fireEvent.click(screen.getByRole('menuitem', { name: 'Templates' }));
    const templatesMenu = screen.getByRole('menu', { name: 'Templates' });

    const jasurItem = within(templatesMenu).getByRole('menuitemradio', { name: 'jasur' });
    const rajItem = within(templatesMenu).getByRole('menuitemradio', { name: 'raj' });
    expect(jasurItem).toHaveAttribute('aria-checked', 'true');
    expect(rajItem).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(rajItem);

    expect(closeCtxMenu).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(handleLoadTemplate).toHaveBeenCalledExactlyOnceWith(rajTemplate);
    });
  });

  it('applies chart type, timeframe, grid, volumes, colors, and cross-timeframe indicators in order', () => {
    const callOrder: string[] = [];
    const dispatchSpy = vi.spyOn(commandBus, 'dispatch').mockImplementation((command) => {
      callOrder.push(`dispatch:${command.type}`);
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const applyChartTypeInPlace = vi.fn(() => {
      callOrder.push('applyChartTypeInPlace');
      return true;
    });
    const prepareIndicatorScopeForTimeframe = vi.fn((tf) => {
      callOrder.push(`prepareScope:${tf}`);
    });
    const clearAll = vi.fn(() => {
      callOrder.push('clearAll');
    });
    const addLocalIndicator = vi.fn(() => {
      callOrder.push('addLocalIndicator');
      return true;
    });
    const refreshCurrentIndicators = vi.fn(() => {
      callOrder.push('refreshCurrentIndicators');
    });
    const persistCurrentIndicators = vi.fn(() => {
      callOrder.push('persistCurrentIndicators');
    });
    const noop = vi.fn();

    const { result } = renderHook(() => {
      const state = useTradingChartContextMenuState('BTCUSD', 'candlestick');
      const controller = useTradingChartContextMenuController({
        activeChartSourceId: 'trading-chart:chart-1',
        activeTimeframe: 'M1',
        addLocalIndicator,
        applyChartTypeInPlace,
        chartSettingsRef: { current: { ...defaultChartProperties, colors: { ...defaultChartProperties.colors } } },
        clearLocalIndicators: noop,
        loadHistory: async () => undefined,
        localIndicatorManager: { clearAll } as unknown as IndicatorManager,
        panelId: 'chart-1',
        persistCurrentIndicators,
        prepareIndicatorScopeForTimeframe,
        prevTimeframeRef: { current: 'M1' },
        refreshCurrentIndicators,
        setActiveTemplateId: state.setActiveTemplateId,
        setCtxAutoScroll: state.setCtxAutoScroll,
        setCtxMenu: state.setCtxMenu,
        setCtxShowTradeHistory: state.setCtxShowTradeHistory,
        setCtxShowTradeHistoryLine: state.setCtxShowTradeHistoryLine,
        setCtxShowTradeLevels: state.setCtxShowTradeLevels,
        setLocalChartType: state.setLocalChartType,
        setTemplateDialogMode: state.setTemplateDialogMode,
        setTemplateDialogOpen: state.setTemplateDialogOpen,
        symbol: 'BTCUSD',
        timeframe: 'M1',
      });
      return { state, controller };
    });

    const greenColors = getPresetSchemeColors('Green and Red');
    const rajTemplate: ChartTemplate = {
      id: 'tpl-raj',
      name: 'raj',
      chartType: 'bar',
      timeframe: 'M15',
      showGrid: false,
      gridType: 'square',
      gridLineStyle: 'solid',
      showVolumes: true,
      indicators: [
        {
          id: 'ema-20',
          name: 'EMA',
          type: 'ema',
          parameters: { period: 20 },
          visible: true,
          color: '#ffaa00',
        },
      ],
      drawingTools: [],
      colorScheme: 'Green and Red',
      chartColors: { ...greenColors },
      colors: {
        background: greenColors.background,
        grid: greenColors.grid,
        candle: { up: greenColors.bullCandle, down: greenColors.bearCandle, border: greenColors.barUp },
        volume: { up: greenColors.bullCandle, down: greenColors.bearCandle },
      },
      createdAt: 1,
      isDefault: false,
    };

    act(() => {
      result.current.controller.handleLoadTemplate(rajTemplate);
    });

    expect(result.current.state.localChartType).toBe('bar');
    expect(result.current.state.activeTemplateId).toBe('tpl-raj');
    expect(applyChartTypeInPlace).toHaveBeenCalledWith('bar');
    expect(dispatchSpy).toHaveBeenCalledWith({
      type: 'SET_CHART_TYPE',
      payload: { chartType: 'bar', targetContextId: 'trading-chart:chart-1' },
    });
    expect(dispatchSpy).toHaveBeenCalledWith({
      type: 'SET_TIMEFRAME',
      payload: { timeframe: 'M15', targetContextId: 'trading-chart:chart-1', panelId: 'chart-1' },
    });

    const props = getChartPropertiesForSymbol(useChartSettingsStore.getState(), 'BTCUSD');
    expect(props.showGrid).toBe(false);
    expect(props.gridType).toBe('square');
    expect(props.gridLineStyle).toBe('solid');
    expect(props.showTickVolumes).toBe(true);
    expect(props.showRealVolumes).toBe(false);
    expect(props.colorScheme).toBe('Green and Red');
    expect(props.colors.bullCandle).toBe(greenColors.bullCandle);
    expect(props.colors.bearCandle).toBe(greenColors.bearCandle);

    // Scope handoff must happen before indicators are cleared, added, and persisted
    expect(prepareIndicatorScopeForTimeframe).toHaveBeenCalledExactlyOnceWith('M15');
    expect(callOrder.indexOf('prepareScope:M15')).toBeLessThan(callOrder.indexOf('clearAll'));
    expect(callOrder.indexOf('clearAll')).toBeLessThan(callOrder.indexOf('addLocalIndicator'));
    expect(callOrder.indexOf('addLocalIndicator')).toBeLessThan(callOrder.indexOf('persistCurrentIndicators'));

    // Switching to Default resets colors, grid, volumes, timeframe, and clears indicators
    const defaultTemplate = initialTemplates[0];
    act(() => {
      result.current.controller.handleLoadTemplate(defaultTemplate);
    });

    const resetProps = getChartPropertiesForSymbol(useChartSettingsStore.getState(), 'BTCUSD');
    expect(result.current.state.localChartType).toBe('candlestick');
    expect(result.current.state.activeTemplateId).toBe('default');
    expect(resetProps.colorScheme).toBe(defaultChartProperties.colorScheme);
    expect(resetProps.colors).toEqual(defaultChartProperties.colors);
    expect(resetProps.showGrid).toBe(true);
    expect(resetProps.showTickVolumes).toBe(false);
    // Same timeframe as activeTimeframe ('M1') should not trigger a cross-timeframe scope switch
    expect(prepareIndicatorScopeForTimeframe).toHaveBeenCalledTimes(1);
  });

  it('resolves legacy saved template colors safely for both light and custom dark backgrounds', () => {
    const lightLegacy = resolveTemplateChartColorSettings(
      {
        isDefault: false,
        colors: {
          background: '#fafbfc',
          grid: 'rgba(255,255,255,0.12)',
          candle: { up: '#087f6c', down: '#ce2938', border: '#087f6c' },
          volume: { up: '#087f6c', down: '#ce2938' },
        },
      },
      { ...defaultChartProperties, colors: { ...defaultChartProperties.colors, foreground: '#ffffff' } },
    );

    expect(lightLegacy).toEqual(expect.objectContaining({
      colorScheme: 'Custom',
      colors: expect.objectContaining({
        background: '#fafbfc',
        foreground: '#334155',
        grid: 'rgba(71, 85, 105, 0.07)',
        bullCandle: '#087f6c',
        bearCandle: '#ce2938',
        barUp: '#087f6c',
        barDown: '#ce2938',
        lineChart: '#087f6c',
        volumes: defaultChartProperties.colors.volumes,
      }),
    }));

    const darkCustomLegacy = resolveTemplateChartColorSettings(
      {
        isDefault: false,
        colors: {
          background: '#1b1026',
          grid: '#443355',
          candle: { up: '#facc15', down: '#ec4899', border: '#eab308' },
          volume: { up: '#38bdf8', down: '#f43f5e' },
        },
      },
      { ...defaultChartProperties, colors: { ...defaultChartProperties.colors, foreground: '#334155' } },
    );

    expect(darkCustomLegacy).toEqual(expect.objectContaining({
      colorScheme: 'Custom',
      colors: expect.objectContaining({
        background: '#1b1026',
        foreground: '#ffffff',
        grid: '#443355',
        bullCandle: '#facc15',
        bearCandle: '#ec4899',
        barUp: '#eab308',
        barDown: '#ec4899',
        lineChart: '#facc15',
        volumes: '#38bdf8',
      }),
    }));
  });
});
