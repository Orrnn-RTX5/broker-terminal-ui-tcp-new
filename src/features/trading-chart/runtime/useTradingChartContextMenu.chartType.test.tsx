// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { commitBrokerAccountSessionScope } from '../../../services/brokerSession';
import { commandBus } from '../../../services/commandBus';
import type { IndicatorManager } from '../../../services/indicatorManager';
import { TRADING_AUTH_REQUEST_EVENT, type TradingAuthIntent } from '../../../services/tradingAuthGate';
import { useAppStore } from '../../../store/useAppStore';
import { defaultChartProperties } from '../../../store/useChartSettingsStore';
import { DEFAULT_TEMPLATE_COLORS, type ChartTemplate } from '../../../store/useTemplateStore';
import type { ChartType } from '../../../types/chart';
import {
  useTradingChartContextMenuController,
  useTradingChartContextMenuState,
} from './useTradingChartContextMenu';

const renderChartTypeMenuHooks = (initialChartType: ChartType = 'candlestick') => {
  const noop = vi.fn();
  const applyChartTypeInPlace = vi.fn(() => true);
  const chartSettingsRef = { current: { ...defaultChartProperties } };
  const prevTimeframeRef = { current: 'M1' as const };
  const localIndicatorManager = {
    clearAll: noop,
  } as unknown as IndicatorManager;

  const hook = renderHook(
    ({ chartType }: { chartType: ChartType }) => {
      const state = useTradingChartContextMenuState('EURUSD', chartType);
      const controller = useTradingChartContextMenuController({
        activeChartSourceId: 'chart-type-sync-test',
        activeTimeframe: 'M1',
        addLocalIndicator: () => false,
        applyChartTypeInPlace,
        chartSettingsRef,
        clearLocalIndicators: noop,
        loadHistory: async () => undefined,
        localIndicatorManager,
        persistCurrentIndicators: noop,
        prevTimeframeRef,
        refreshCurrentIndicators: noop,
        setActiveTemplateId: state.setActiveTemplateId,
        setCtxAutoScroll: state.setCtxAutoScroll,
        setCtxMenu: state.setCtxMenu,
        setCtxShowTradeHistory: state.setCtxShowTradeHistory,
        setCtxShowTradeHistoryLine: state.setCtxShowTradeHistoryLine,
        setCtxShowTradeLevels: state.setCtxShowTradeLevels,
        setLocalChartType: state.setLocalChartType,
        setTemplateDialogMode: state.setTemplateDialogMode,
        setTemplateDialogOpen: state.setTemplateDialogOpen,
        symbol: 'EURUSD',
        timeframe: 'M1',
      });
      return { state, controller };
    },
    { initialProps: { chartType: initialChartType } },
  );

  return { ...hook, applyChartTypeInPlace };
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  act(() => {
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      tokenExpiresAt: null,
    });
    commitBrokerAccountSessionScope({ authenticated: false, accountId: null, brokerId: '', serverUrl: '' });
  });
});

describe('useTradingChartContextMenuState localChartType sync', () => {
  it('follows chartType back to candlestick via non-menu path after menu selects line', () => {
    vi.useFakeTimers();
    const dispatchSpy = vi.spyOn(commandBus, 'dispatch').mockImplementation(() => undefined);
    const { result, rerender, applyChartTypeInPlace } = renderChartTypeMenuHooks('candlestick');

    expect(result.current.state.localChartType).toBe('candlestick');

    act(() => {
      result.current.controller.handleCtxChartTypeChange('line');
    });

    expect(applyChartTypeInPlace).toHaveBeenCalledWith('line');
    expect(result.current.state.localChartType).toBe('line');

    act(() => {
      vi.runAllTimers();
    });
    expect(dispatchSpy).toHaveBeenCalledWith({
      type: 'SET_CHART_TYPE',
      payload: { chartType: 'line', targetContextId: 'chart-type-sync-test' },
    });

    rerender({ chartType: 'line' });
    expect(result.current.state.localChartType).toBe('line');

    // Non-menu chart type change (e.g. TopToolbar or Alt+2 shortcut) updates the prop directly.
    rerender({ chartType: 'candlestick' });
    expect(result.current.state.localChartType).toBe('candlestick');
  });

  it('follows chartType back to candlestick via non-menu path after template load sets area', () => {
    vi.spyOn(commandBus, 'dispatch').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { result, rerender } = renderChartTypeMenuHooks('candlestick');

    const template: ChartTemplate = {
      id: 'area-template',
      name: 'Area Template',
      chartType: 'area',
      timeframe: 'M1',
      showGrid: true,
      showVolumes: false,
      indicators: [],
      drawingTools: [],
      colors: DEFAULT_TEMPLATE_COLORS,
      createdAt: 1,
    };

    act(() => {
      result.current.controller.handleLoadTemplate(template);
    });
    expect(result.current.state.localChartType).toBe('area');

    rerender({ chartType: 'area' });
    expect(result.current.state.localChartType).toBe('area');

    rerender({ chartType: 'candlestick' });
    expect(result.current.state.localChartType).toBe('candlestick');
  });

  it('gates Save Template behind login when logged out and resets active template on session scope change', () => {
    const authEvents: TradingAuthIntent[] = [];
    const listener = (event: Event) => {
      authEvents.push((event as CustomEvent<TradingAuthIntent>).detail);
    };
    window.addEventListener(TRADING_AUTH_REQUEST_EVENT, listener);

    const { result } = renderChartTypeMenuHooks('candlestick');

    // Logged out -> Save Template triggers auth dialog and does not open the save sheet
    act(() => {
      result.current.controller.handleOpenTemplateDialog('save');
    });
    expect(result.current.state.templateDialogOpen).toBe(false);
    expect(authEvents).toEqual([
      {
        kind: 'mutation',
        source: 'chart-template',
        actionLabel: 'Save Template',
        symbol: 'EURUSD',
      },
    ]);

    // Logged out -> Load Template still opens so Default can be applied
    act(() => {
      result.current.controller.handleOpenTemplateDialog('load');
    });
    expect(result.current.state.templateDialogOpen).toBe(true);
    expect(result.current.state.templateDialogMode).toBe('load');

    // Login -> Save Template opens cleanly, and logout clears activeTemplateId and closes dialog
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '200034',
      authToken: 'valid-jwt',
      tokenExpiresAt: Date.now() + 60_000,
    });
    act(() => {
      commitBrokerAccountSessionScope({
        authenticated: true,
        accountId: '200034',
        brokerId: 'orrnn',
        serverUrl: 'https://orrnn.example',
      });
    });
    act(() => {
      result.current.state.setActiveTemplateId('custom-raj');
      result.current.controller.handleOpenTemplateDialog('save');
    });
    expect(result.current.state.templateDialogOpen).toBe(true);
    expect(result.current.state.templateDialogMode).toBe('save');
    expect(result.current.state.activeTemplateId).toBe('custom-raj');

    act(() => {
      commitBrokerAccountSessionScope({
        authenticated: false,
        accountId: null,
        brokerId: 'orrnn',
        serverUrl: 'https://orrnn.example',
      });
    });
    expect(result.current.state.activeTemplateId).toBeNull();
    expect(result.current.state.templateDialogOpen).toBe(false);

    window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, listener);
  });
});
