// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TopToolbar } from './TopToolbar';
import { commandBus } from '../../services/commandBus';
import { useDockLayoutStore } from '../../store/useDockLayoutStore';
import { useChartSettingsStore } from '../../store/useChartSettingsStore';
import { useTerminalBarsStore } from '../../store/useTerminalBarsStore';
import { useLastSymbolStore } from '../../store/useLastSymbolStore';
import type { DockLayout } from '../../services/dockManager';
import { runOutsideChartFocus } from '../../utils/advancedViewRootClasses';
import {
  activateActiveChartSource,
  bindActiveChartSourceInteractions,
  clearActiveChartSources,
  registerActiveChartSource,
} from '../../services/activeChartSource';

const originalElectron = window.electron;
const originalLayout = useDockLayoutStore.getState().layout;
const originalChartSettings = useChartSettingsStore.getState();
const originalLastSymbolState = useLastSymbolStore.getState();
const chartElements: HTMLElement[] = [];

const toolbarProps = (): ComponentProps<typeof TopToolbar> => ({
  chartType: 'candlestick', timeframe: 'M5', symbol: 'BTCUSD',
  onChartTypeChange: vi.fn(), onTimeframeChange: vi.fn(), onRefreshConnection: vi.fn(),
  feedStatus: { symbols: [], loading: false, settled: true, current: true, error: null },
});

const setTradeHistorySettings = (showTradeHistory: boolean, showTradeHistoryArrows: boolean) => {
  useChartSettingsStore.setState({
    globalProperties: {
      ...originalChartSettings.globalProperties,
      showTradeHistory,
      showTradeHistoryArrows,
    },
    symbolProperties: {},
  });
};

const openTradeHistoryDialog = () => {
  const trigger = screen.getByRole('button', { name: 'Trade History Overlays' });
  fireEvent.click(trigger);
  return {
    trigger,
    dialog: screen.getByRole('dialog', { name: 'Trade History' }),
  };
};

const desktopChartLayout = (type: 'tabs' | 'split' = 'tabs', activeTab = 'chart-a'): DockLayout => ({
  version: originalLayout.version,
  root: {
    id: 'test-charts', type, ratio: 1, direction: 'horizontal', activeTab,
    children: [
      { id: 'chart-a', title: 'BTCUSD,M5', component: 'Chart', props: { symbol: 'BTCUSD', timeframe: 'M5', chartType: 'candlestick' } },
      { id: 'chart-b', title: 'XAUUSD,M5', component: 'Chart', props: { symbol: 'XAUUSD', timeframe: 'M5', chartType: 'line' } },
    ],
  },
  floatingPanels: [],
});

const prepareDesktopCharts = (layout: DockLayout) => {
  Object.defineProperty(window, 'electron', { configurable: true, writable: true, value: { window: {} } });
  clearActiveChartSources();
  commandBus.clearHistory();
  useDockLayoutStore.getState().setLayout(layout);
  const containers = ['chart-a', 'chart-b'].map(id => {
    const container = document.createElement('div');
    container.dataset.dockTabContent = id;
    container.style.display = layout.root.type === 'tabs' && layout.root.activeTab !== id ? 'none' : 'block';
    document.body.appendChild(container);
    chartElements.push(container);
    registerActiveChartSource({ id: `trading-chart:${id}`, getContainer: () => container });
    bindActiveChartSourceInteractions(`trading-chart:${id}`, container);
    return container;
  });
  activateActiveChartSource(`trading-chart:${layout.root.activeTab}`);
  return containers;
};

afterEach(() => {
  cleanup();
  useTerminalBarsStore.setState({ timeframesVisible: true });
  useLastSymbolStore.setState(originalLastSymbolState);
  clearActiveChartSources();
  chartElements.splice(0).forEach(element => element.remove());
  useDockLayoutStore.getState().setLayout(originalLayout);
  useChartSettingsStore.setState({
    globalProperties: originalChartSettings.globalProperties,
    symbolProperties: originalChartSettings.symbolProperties,
  });
  Object.defineProperty(window, 'electron', { configurable: true, writable: true, value: originalElectron });
  commandBus.clearHistory();
});

describe('toolbar selection synchronization', () => {
  it.each([false, true])('toggles chart focus from the menu when Light is %s and clears it on arrangement', (light) => {
    Object.defineProperty(window, 'electron', { configurable: true, writable: true, value: undefined });
    // A theme chosen after light became the default (see savedTheme.ts).
    localStorage.setItem('rtx5-default-light-theme-v1', '1');
    localStorage.setItem('rtx5-advanced-view-enabled', String(light));
    localStorage.setItem('rtx5-theme', light ? 'light' : 'dark');
    sessionStorage.removeItem('rtx5-focus-chart');
    render(<TopToolbar {...toolbarProps()} />);
    const openFocusMenu = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open application menu' }));
      const menu = screen.getByRole('menu', { name: 'Application menu' });
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Terminal' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'View & interface' }));
      return screen.getByRole('menuitemcheckbox', { name: 'Focus Chart' });
    };
    fireEvent.click(openFocusMenu());
    expect(document.documentElement).toHaveClass('rtx-advanced-focus-chart');
    expect(document.documentElement.classList.contains('theme-light')).toBe(light);
    expect(sessionStorage.getItem('rtx5-focus-chart')).toBe('true');
    expect(JSON.parse(localStorage.getItem('rtx5-advanced-view-options')!)).not.toHaveProperty('focusChart');
    fireEvent.click(openFocusMenu());
    expect(document.documentElement).not.toHaveClass('rtx-advanced-focus-chart');
    fireEvent.click(openFocusMenu());
    act(() => runOutsideChartFocus(vi.fn()));
    expect(document.documentElement).not.toHaveClass('rtx-advanced-focus-chart');
    expect(sessionStorage.getItem('rtx5-focus-chart')).toBe('false');
    expect(openFocusMenu()).toHaveAttribute('aria-checked', 'false');
    cleanup();
    sessionStorage.removeItem('rtx5-focus-chart');
    localStorage.removeItem('rtx5-advanced-view-enabled');
    localStorage.removeItem('rtx5-theme');
    localStorage.removeItem('rtx5-default-light-theme-v1');
  });

  it('opens in the Light theme when no theme was ever saved, and saves that as the choice', () => {
    Object.defineProperty(window, 'electron', { configurable: true, writable: true, value: undefined });
    localStorage.removeItem('rtx5-default-light-theme-v1');
    localStorage.removeItem('rtx5-advanced-view-enabled');
    localStorage.removeItem('rtx5-theme');
    render(<TopToolbar {...toolbarProps()} />);

    expect(document.documentElement).toHaveClass('theme-light', 'rtx-advanced-view', 'rtx-skin-untitled-light');
    expect(document.documentElement).not.toHaveClass('theme-dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('rtx5-advanced-view-enabled')).toBe('true');
    expect(localStorage.getItem('rtx5-theme')).toBe('light');
    // The menu offers the way out of the default, not into it.
    fireEvent.click(screen.getByRole('button', { name: 'Open application menu' }));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Application menu' })).getByRole('menuitem', { name: 'Theme' }));
    expect(screen.getByRole('menuitem', { name: 'Dark Theme' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Light Theme' })).toBeNull();
    cleanup();
    localStorage.removeItem('rtx5-advanced-view-enabled');
    localStorage.removeItem('rtx5-theme');
    localStorage.removeItem('rtx5-default-light-theme-v1');
  });

  it.each(['web', 'desktop'])('keeps the %s bug-report button in the header outside the scrolling chart commands', (surface) => {
    if (surface === 'desktop') prepareDesktopCharts(desktopChartLayout());
    else Object.defineProperty(window, 'electron', { configurable: true, writable: true, value: undefined });
    const onOpen = vi.fn();
    window.addEventListener('rtx5:open-bug-report', onOpen);
    try {
      const { container } = render(<TopToolbar {...toolbarProps()} />);
      const trigger = screen.getByRole('button', { name: 'Report a Bug' });
      expect(container.querySelector('.rtx-top-chrome')).toContainElement(trigger);
      expect(trigger.closest('.rtx-chart-toolbar-scroll')).toBeNull();
      expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
      fireEvent.click(trigger);
      expect(onOpen).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('rtx5:open-bug-report', onOpen);
    }
  });

  it('updates Last Symbol with chart selection without waiting for a trade or changing trade history', () => {
    useLastSymbolStore.setState({ lastSymbol: 'EURUSD', lastTradeSide: 'BUY', lastTradeTime: 123 });
    const props = toolbarProps();
    const view = render(<TopToolbar {...props} />);
    expect(screen.getByRole('button', { name: 'Last Symbol BTCUSD — Trader Panel (Shift+B/S/X)' }).querySelector('svg')).toBeNull();

    view.rerender(<TopToolbar {...props} symbol="XAUUSD.raw" />);
    expect(screen.getByRole('button', { name: 'Last Symbol XAUUSD.raw — Trader Panel (Shift+B/S/X)' })).toHaveTextContent('XAUUSD.raw');
    expect(useLastSymbolStore.getState()).toMatchObject({ lastSymbol: 'EURUSD', lastTradeSide: 'BUY', lastTradeTime: 123 });
  });

  it.each(['web', 'desktop'])('hides and restores the %s timeframe strip without changing the selected chart period', (surface) => {
    if (surface === 'desktop') prepareDesktopCharts(desktopChartLayout());
    else Object.defineProperty(window, 'electron', { configurable: true, writable: true, value: undefined });
    const props = toolbarProps();
    render(<TopToolbar {...props} />);

    expect(screen.getByRole('radiogroup', { name: 'Chart timeframes' })).toBeInTheDocument();
    act(() => useTerminalBarsStore.getState().toggleTimeframes());
    expect(screen.queryByRole('radiogroup', { name: 'Chart timeframes' })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Candlesticks' })).toBeInTheDocument();
    expect(props.onTimeframeChange).not.toHaveBeenCalled();
    expect(commandBus.getHistory().filter(command => command.type === 'SET_TIMEFRAME')).toHaveLength(0);

    act(() => useTerminalBarsStore.getState().toggleTimeframes());
    expect(screen.getByRole('radio', { name: 'M5 — Timeframe: 5 minutes' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: 'M15 — Timeframe: 15 minutes' }));
    expect(props.onTimeframeChange).toHaveBeenCalledWith('M15');
    expect(commandBus.getHistory().filter(command => command.type === 'SET_TIMEFRAME')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ timeframe: 'M15' }) }),
    ]);
  });

  it('reflects a restored symbol timeframe without sending a command back to the previous chart', () => {
    commandBus.clearHistory();
    const props = toolbarProps();
    const view = render(<TopToolbar {...props} />);
    expect(screen.getByRole('radio', { name: 'M5 — Timeframe: 5 minutes' })).toHaveAttribute('aria-checked', 'true');
    expect(commandBus.getHistory().filter(command => command.type === 'SET_TIMEFRAME' || command.type === 'SET_CHART_TYPE')).toHaveLength(0);
    view.rerender(<TopToolbar {...props} symbol="XAUUSD" timeframe="M1" />);
    expect(screen.getByRole('radio', { name: 'M1 — Timeframe: 1 minute' })).toHaveAttribute('aria-checked', 'true');
    expect(commandBus.getHistory().filter(command => command.type === 'SET_TIMEFRAME' || command.type === 'SET_CHART_TYPE')).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: 'M15 — Timeframe: 15 minutes' }));
    expect(commandBus.getHistory().filter(command => command.type === 'SET_TIMEFRAME')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ timeframe: 'M15' }) }),
    ]);
  });

  it('shows the saved chart type when restoring a desktop tab without changing the chart', () => {
    prepareDesktopCharts(desktopChartLayout('tabs', 'chart-b'));
    render(<TopToolbar {...toolbarProps()} />);

    expect(screen.getByRole('radio', { name: 'Line Chart' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Candlesticks' })).toHaveAttribute('aria-checked', 'false');
    expect(commandBus.getHistory().filter(command => command.type === 'SET_CHART_TYPE')).toHaveLength(0);
  });

  it('follows desktop tab switches while the global chart type remains unchanged', async () => {
    const consoleError = vi.spyOn(console, 'error');
    const [first, second] = prepareDesktopCharts(desktopChartLayout());
    render(<TopToolbar {...toolbarProps()} />);
    expect(screen.getByRole('radio', { name: 'Candlesticks' })).toHaveAttribute('aria-checked', 'true');

    await act(async () => {
      first.style.display = 'none';
      second.style.display = 'block';
      useDockLayoutStore.getState().setActiveTab('test-charts', 'chart-b');
    });

    expect(screen.getByRole('radio', { name: 'Line Chart' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Candlesticks' })).toHaveAttribute('aria-checked', 'false');
    expect(commandBus.getHistory().filter(command => command.type === 'SET_CHART_TYPE')).toHaveLength(0);
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('while rendering a different component');
    consoleError.mockRestore();
  });

  it('follows focused desktop split panes without a layout change', async () => {
    const [first, second] = prepareDesktopCharts(desktopChartLayout('split'));
    const layout = useDockLayoutStore.getState().layout;
    render(<TopToolbar {...toolbarProps()} />);

    await act(async () => { fireEvent.pointerDown(second); });
    expect(screen.getByRole('radio', { name: 'Line Chart' })).toHaveAttribute('aria-checked', 'true');
    await act(async () => { fireEvent.pointerDown(first); });
    expect(screen.getByRole('radio', { name: 'Candlesticks' })).toHaveAttribute('aria-checked', 'true');
    expect(useDockLayoutStore.getState().layout).toBe(layout);
    expect(commandBus.getHistory().filter(command => command.type === 'SET_CHART_TYPE')).toHaveLength(0);
  });

  it('sends one targeted chart-type command and selects its icon when clicked', () => {
    prepareDesktopCharts(desktopChartLayout());
    render(<TopToolbar {...toolbarProps()} />);

    fireEvent.click(screen.getByRole('radio', { name: 'Area Chart' }));

    expect(screen.getByRole('radio', { name: 'Area Chart' })).toHaveAttribute('aria-checked', 'true');
    expect(commandBus.getHistory().filter(command => command.type === 'SET_CHART_TYPE')).toEqual([
      expect.objectContaining({ payload: { chartType: 'area', targetContextId: 'trading-chart:chart-a' } }),
    ]);
  });

  it('preserves the web toolbar selection when a desktop-style chart source changes', () => {
    const [, second] = prepareDesktopCharts(desktopChartLayout('split'));
    Object.defineProperty(window, 'electron', { configurable: true, writable: true, value: undefined });
    render(<TopToolbar {...toolbarProps()} />);

    fireEvent.pointerDown(second);
    expect(screen.getByRole('radio', { name: 'Candlesticks' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Line Chart' })).toHaveAttribute('aria-checked', 'false');
  });

  it('updates the period separator selected state when toggled off and on', () => {
    prepareDesktopCharts(desktopChartLayout());
    useChartSettingsStore.setState({
      globalProperties: { ...originalChartSettings.globalProperties, showPeriodSeparators: true },
      symbolProperties: {},
    });
    render(<TopToolbar {...toolbarProps()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Hide Period Separators' }));
    expect(screen.getByRole('button', { name: 'Show Period Separators' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Show Period Separators' }));
    expect(screen.getByRole('button', { name: 'Hide Period Separators' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('toggles the opposite-direction Chart Shift button and dispatches SET_CHART_SHIFT for the active chart', () => {
    prepareDesktopCharts(desktopChartLayout());
    useChartSettingsStore.setState({
      globalProperties: { ...originalChartSettings.globalProperties, chartShift: false },
      symbolProperties: {},
    });
    render(<TopToolbar {...toolbarProps()} />);

    const jumpButton = screen.getByRole('button', { name: 'Jump to Latest Candle' });
    const shiftButton = screen.getByRole('button', { name: 'Chart Shift' });
    expect(jumpButton.querySelector('[data-chart-command-icon="auto-scroll"]')).not.toBeNull();
    expect(shiftButton.querySelector('[data-chart-command-icon="chart-shift"]')).not.toBeNull();
    expect(jumpButton).toHaveAttribute('aria-pressed', 'true');
    expect(shiftButton).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(shiftButton);
    expect(jumpButton).toHaveAttribute('aria-pressed', 'false');
    expect(shiftButton).toHaveAttribute('aria-pressed', 'true');
    expect(useChartSettingsStore.getState().symbolProperties.BTCUSD.chartShift).toBe(true);
    expect(commandBus.getHistory().filter(command => command.type === 'SET_CHART_SHIFT')).toEqual([
      expect.objectContaining({ payload: { enabled: true, targetContextId: 'trading-chart:chart-a' } }),
    ]);

    fireEvent.click(jumpButton);
    expect(jumpButton).toHaveAttribute('aria-pressed', 'true');
    expect(shiftButton).toHaveAttribute('aria-pressed', 'false');
    expect(useChartSettingsStore.getState().symbolProperties.BTCUSD.chartShift).toBe(false);
    expect(commandBus.getHistory().filter(command => command.type === 'SET_CHART_SHIFT')).toEqual([
      expect.objectContaining({ payload: { enabled: true, targetContextId: 'trading-chart:chart-a' } }),
      expect.objectContaining({ payload: { enabled: false, targetContextId: 'trading-chart:chart-a' } }),
    ]);
    expect(commandBus.getHistory().filter(command => command.type === 'JUMP_TO_LATEST_CANDLE')).toEqual([
      expect.objectContaining({ payload: { targetContextId: 'trading-chart:chart-a' } }),
    ]);
  });

  it('opens the trade history dialog with its trigger and controls correctly associated', () => {
    setTradeHistorySettings(true, true);
    render(<TopToolbar {...toolbarProps()} />);
    const trigger = screen.getByRole('button', { name: 'Trade History Overlays' });

    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).not.toHaveAttribute('aria-controls');
    expect(trigger).not.toHaveAttribute('aria-pressed');

    const { dialog } = openTradeHistoryDialog();

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(trigger).toHaveAttribute('aria-controls', dialog.id);
    expect(trigger).not.toHaveAttribute('aria-pressed');
    expect(screen.getByRole('group', { name: 'Trade history overlay controls' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Entry / close line' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Entry / close arrows' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Reset to Defaults' })).toBeDisabled();
  });

  it('updates the line and arrow switches independently and flushes each overlay change', () => {
    setTradeHistorySettings(true, true);
    const handleFlush = vi.fn();
    window.addEventListener('rtx:flush-trade-overlay', handleFlush);

    try {
      render(<TopToolbar {...toolbarProps()} />);
      openTradeHistoryDialog();
      const lineSwitch = screen.getByRole('switch', { name: 'Entry / close line' });
      const arrowsSwitch = screen.getByRole('switch', { name: 'Entry / close arrows' });

      fireEvent.click(lineSwitch);
      expect(lineSwitch).not.toBeChecked();
      expect(arrowsSwitch).toBeChecked();
      expect(useChartSettingsStore.getState().globalProperties.showTradeHistory).toBe(false);
      expect(useChartSettingsStore.getState().globalProperties.showTradeHistoryArrows).toBe(true);
      expect(useChartSettingsStore.getState().symbolProperties.BTCUSD.showTradeHistory).toBe(false);
      expect(useChartSettingsStore.getState().symbolProperties.BTCUSD.showTradeHistoryArrows).toBe(true);
      expect(handleFlush).toHaveBeenCalledTimes(1);

      fireEvent.click(arrowsSwitch);
      expect(lineSwitch).not.toBeChecked();
      expect(arrowsSwitch).not.toBeChecked();
      expect(useChartSettingsStore.getState().globalProperties.showTradeHistory).toBe(false);
      expect(useChartSettingsStore.getState().globalProperties.showTradeHistoryArrows).toBe(false);
      expect(useChartSettingsStore.getState().symbolProperties.BTCUSD.showTradeHistory).toBe(false);
      expect(useChartSettingsStore.getState().symbolProperties.BTCUSD.showTradeHistoryArrows).toBe(false);
      expect(handleFlush).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener('rtx:flush-trade-overlay', handleFlush);
    }
  });

  it('resets both trade history switches to their defaults and disables Reset', () => {
    setTradeHistorySettings(false, false);
    render(<TopToolbar {...toolbarProps()} />);
    openTradeHistoryDialog();
    const lineSwitch = screen.getByRole('switch', { name: 'Entry / close line' });
    const arrowsSwitch = screen.getByRole('switch', { name: 'Entry / close arrows' });
    const resetButton = screen.getByRole('button', { name: 'Reset to Defaults' });

    expect(lineSwitch).not.toBeChecked();
    expect(arrowsSwitch).not.toBeChecked();
    expect(resetButton).toBeEnabled();

    fireEvent.click(resetButton);

    expect(lineSwitch).toBeChecked();
    expect(arrowsSwitch).toBeChecked();
    expect(useChartSettingsStore.getState().globalProperties.showTradeHistory).toBe(true);
    expect(useChartSettingsStore.getState().globalProperties.showTradeHistoryArrows).toBe(true);
    expect(useChartSettingsStore.getState().symbolProperties.BTCUSD.showTradeHistory).toBe(true);
    expect(useChartSettingsStore.getState().symbolProperties.BTCUSD.showTradeHistoryArrows).toBe(true);
    expect(resetButton).toBeDisabled();
  });

  it('syncs trade history and period separator toggles to the active chart target and existing per-symbol overrides', () => {
    Object.defineProperty(window, 'electron', { configurable: true, writable: true, value: { window: {} } });
    clearActiveChartSources();
    const activeContainer = document.createElement('div');
    document.body.appendChild(activeContainer);
    chartElements.push(activeContainer);
    registerActiveChartSource({
      id: 'trading-chart:chart-b',
      getContainer: () => activeContainer,
      getSymbol: () => 'XAUUSD',
      getTimeframe: () => 'M1',
    });
    activateActiveChartSource('trading-chart:chart-b');

    useChartSettingsStore.setState({
      globalProperties: {
        ...originalChartSettings.globalProperties,
        showTradeHistory: true,
        showTradeHistoryArrows: true,
        showPeriodSeparators: true,
      },
      symbolProperties: {
        XAUUSD: {
          ...originalChartSettings.globalProperties,
          showTradeHistory: true,
          showTradeHistoryArrows: true,
          showPeriodSeparators: true,
        },
        EURUSD: {
          ...originalChartSettings.globalProperties,
          showTradeHistory: true,
          showTradeHistoryArrows: true,
          showPeriodSeparators: true,
        },
      },
    });

    render(<TopToolbar {...toolbarProps()} symbol="BTCUSD" />);
    openTradeHistoryDialog();

    const lineSwitch = screen.getByRole('switch', { name: 'Entry / close line' });
    const arrowsSwitch = screen.getByRole('switch', { name: 'Entry / close arrows' });
    const resetButton = screen.getByRole('button', { name: 'Reset to Defaults' });

    fireEvent.click(lineSwitch);
    expect(lineSwitch).not.toBeChecked();
    expect(resetButton).toBeEnabled();
    expect(useChartSettingsStore.getState().symbolProperties.XAUUSD.showTradeHistory).toBe(false);
    expect(useChartSettingsStore.getState().symbolProperties.EURUSD.showTradeHistory).toBe(false);
    expect(useChartSettingsStore.getState().symbolProperties.BTCUSD.showTradeHistory).toBe(false);

    fireEvent.click(arrowsSwitch);
    expect(arrowsSwitch).not.toBeChecked();
    expect(useChartSettingsStore.getState().symbolProperties.XAUUSD.showTradeHistoryArrows).toBe(false);
    expect(useChartSettingsStore.getState().symbolProperties.EURUSD.showTradeHistoryArrows).toBe(false);

    fireEvent.click(resetButton);
    expect(lineSwitch).toBeChecked();
    expect(arrowsSwitch).toBeChecked();
    expect(resetButton).toBeDisabled();
    expect(useChartSettingsStore.getState().symbolProperties.XAUUSD.showTradeHistory).toBe(true);
    expect(useChartSettingsStore.getState().symbolProperties.XAUUSD.showTradeHistoryArrows).toBe(true);
    expect(useChartSettingsStore.getState().symbolProperties.EURUSD.showTradeHistory).toBe(true);
    expect(useChartSettingsStore.getState().symbolProperties.EURUSD.showTradeHistoryArrows).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Hide Period Separators' }));
    expect(screen.getByRole('button', { name: 'Show Period Separators' })).toHaveAttribute('aria-pressed', 'false');
    expect(useChartSettingsStore.getState().symbolProperties.XAUUSD.showPeriodSeparators).toBe(false);
    expect(useChartSettingsStore.getState().symbolProperties.EURUSD.showPeriodSeparators).toBe(false);
  });

  it('closes the trade history dialog on Escape and restores focus to its trigger', () => {
    setTradeHistorySettings(true, true);
    render(<TopToolbar {...toolbarProps()} />);
    const { trigger } = openTradeHistoryDialog();
    const lineSwitch = screen.getByRole('switch', { name: 'Entry / close line' });
    lineSwitch.focus();
    expect(lineSwitch).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Trade History' })).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('closes the trade history dialog on an outside mousedown', () => {
    setTradeHistorySettings(true, true);
    render(<TopToolbar {...toolbarProps()} />);
    const { trigger } = openTradeHistoryDialog();

    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole('dialog', { name: 'Trade History' })).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('portals the web application menu into the left rail slot and places the RTX5 logo at the top-left slot', () => {
    Object.defineProperty(window, 'electron', { configurable: true, writable: true, value: undefined });
    const railSlot = document.createElement('div');
    railSlot.className = 'web-drawing-tools-rail__menu-slot';
    document.body.appendChild(railSlot);
    try {
      const { container } = render(
        <TopToolbar {...toolbarProps()} webMenuSlot={railSlot} expectWebMenuInRail />,
      );
      const mainToolbar = container.querySelector('.rtx-main-toolbar') as HTMLElement;
      const brandSlot = mainToolbar.querySelector('.rtx-toolbar-brand-slot') as HTMLElement;
      expect(brandSlot).toBeInTheDocument();
      expect(mainToolbar.firstElementChild).toBe(brandSlot);
      expect(brandSlot.querySelector('[data-testid="toolbar-rtx5-brand"]')).toBeInTheDocument();

      const launcherButton = within(railSlot).getByRole('button', { name: 'Open application menu' });
      expect(launcherButton).toBeInTheDocument();
      expect(launcherButton.closest('.rtx-menu-launcher')).toHaveAttribute('data-placement', 'rail');
      expect(mainToolbar.contains(launcherButton)).toBe(false);
    } finally {
      railSlot.remove();
    }
  });
});
