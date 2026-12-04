// @vitest-environment jsdom
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const activeChartSource = vi.hoisted(() => ({
  id: 'chart-xauusd-m15' as string | undefined,
}));

vi.mock('../services/activeChartSource', () => ({
  activateActiveChartSource: (id: string) => {
    activeChartSource.id = id;
    return { id, canvas: null, container: null };
  },
  getActiveChartSourceId: () => activeChartSource.id ?? null,
  subscribeActiveChartSource: () => () => {},
  getActiveChartSource: () => activeChartSource.id ? {
    id: activeChartSource.id,
    canvas: null,
    container: null,
    symbol: 'XAUUSD',
    timeframe: 'M15',
  } : null,
}));

import { ReplayToolbar } from '../features/bar-replay/components/ReplayToolbar';
import { __setBarReplayFlagOverridesForTests } from '../features/bar-replay/flags';
import { useReplayStore } from '../features/bar-replay/useReplayStore';
import { commandBus } from '../services/commandBus';
import { keyboardShortcutManager } from '../services/keyboardShortcutManager';
import { resetWorkspaceLayout } from '../services/resetLayout';
import { useDrawingSidebarStore } from '../store/useDrawingSidebarStore';
import {
  DEFAULT_FAVORITE_DRAWING_TOOLS,
  FAVORITE_DRAWING_TOOLS_STORAGE_KEY,
  useFavoriteDrawingToolsStore,
} from '../store/useFavoriteDrawingToolsStore';
import { FavoriteDrawingToolsToolbar } from './FavoriteDrawingToolsToolbar';
import { WebDrawingToolsRail } from './WebDrawingToolsRail';

const PANEL_ID = 'panel-xauusd';

const WorkspaceHarness = () => {
  const sidebarVisible = useDrawingSidebarStore((state) => state.visible);
  return (
    <div style={{ position: 'relative', width: 1200, height: 700 }}>
      {sidebarVisible && <WebDrawingToolsRail selectedSymbol="XAUUSD" />}
      <FavoriteDrawingToolsToolbar />
      <ReplayToolbar panelId={PANEL_ID} timeframe="M15" />
    </div>
  );
};

const initialToolbarVisible = useFavoriteDrawingToolsStore.getState().toolbarVisible;

describe('Favorites drawing tools toolbar (live + Replay), bottom-center chart placement & All-Tools picker', () => {
  let disposeKeyboard: (() => void) | undefined;

  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    commandBus.clearHistory();
    keyboardShortcutManager.clear();
    disposeKeyboard = keyboardShortcutManager.initialize();
    activeChartSource.id = 'chart-xauusd-m15';
    __setBarReplayFlagOverridesForTests({ barReplay: true, replayTrading: true });
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    useDrawingSidebarStore.setState({ visible: true, requestedMenu: null });
    useFavoriteDrawingToolsStore.setState({
      favorites: [...DEFAULT_FAVORITE_DRAWING_TOOLS],
      hasCustomized: false,
      toolbarVisible: false,
      position: null,
    });
  });

  afterEach(() => {
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    __setBarReplayFlagOverridesForTests(null);
    cleanup();
    disposeKeyboard?.();
    keyboardShortcutManager.clear();
    vi.restoreAllMocks();
  });

  it('starts hidden by default, toggles the 5 default tools via the bottom-left star, and stays available across Replay transitions', () => {
    expect(initialToolbarVisible).toBe(false);
    render(<WorkspaceHarness />);

    // Live chart mode (outside Replay): floating favorites bar starts OFF by default; bottom-left star toggle is unpressed.
    expect(screen.queryByTestId('favorite-drawing-tools-toolbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('drawing-rail-favorites-toggle')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('bar-replay-favorites-trigger')).not.toBeInTheDocument();

    // Clicking the bottom-left star toggle reveals the horizontal favorites bar with the 5 default tools.
    fireEvent.click(screen.getByTestId('drawing-rail-favorites-toggle'));
    const toolbar = screen.getByTestId('favorite-drawing-tools-toolbar');
    expect(toolbar).toHaveAttribute('aria-orientation', 'horizontal');
    expect(screen.getByTestId('drawing-rail-favorites-toggle')).toHaveAttribute('aria-pressed', 'true');

    const orderedKeys = Array.from(
      toolbar.querySelectorAll<HTMLButtonElement>('[data-favorite-tool-key]'),
    ).map((btn) => btn.dataset.favoriteToolKey);
    expect(orderedKeys).toEqual([
      'measure:long_position',
      'measure:short_position',
      'trendline:trendline',
      'hline:horizontal_line',
      'shapes:rectangle',
    ]);

    // Clicking Long position on the live chart horizontal toolbar dispatches SELECT_TOOL and marks it active.
    fireEvent.click(screen.getByTestId('favorite-drawing-tool-measure:long_position'));
    expect(commandBus.getHistory().at(-1)).toMatchObject({
      type: 'SELECT_TOOL',
      payload: {
        tool: 'measure',
        subtype: 'long_position',
        targetContextId: 'chart-xauusd-m15',
      },
    });
    expect(screen.getByTestId('favorite-drawing-tool-measure:long_position')).toHaveAttribute('data-active', 'true');

    // Bottom-left star toggle hides and restores the floating toolbar on live charts.
    fireEvent.click(screen.getByTestId('drawing-rail-favorites-toggle'));
    expect(screen.queryByTestId('favorite-drawing-tools-toolbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('drawing-rail-favorites-toggle')).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(screen.getByTestId('drawing-rail-favorites-toggle'));
    expect(screen.getByTestId('favorite-drawing-tools-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-rail-favorites-toggle')).toHaveAttribute('aria-pressed', 'true');

    // Entering and exiting Replay keeps the Favorites UI available.
    act(() => {
      useReplayStore.setState({
        activePanelId: PANEL_ID,
        symbol: 'XAUUSD',
        timeframe: 'M15',
        status: 'selecting',
      });
    });
    expect(screen.getByTestId('favorite-drawing-tools-toolbar')).toBeInTheDocument();

    act(() => {
      useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    });
    expect(screen.getByTestId('favorite-drawing-tools-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-rail-favorites-toggle')).toBeInTheDocument();
  });

  it('positions the floating Favorites bar by default at the bottom-center of the chart above the time axis regardless of what is below the chart, and resets on Reset Layout', () => {
    act(() => {
      useFavoriteDrawingToolsStore.setState({ toolbarVisible: true });
    });
    const { container } = render(
      <div data-testid="workspace-root" style={{ position: 'relative', width: 1200, height: 700 }}>
        <FavoriteDrawingToolsToolbar />
        <div className="rtx-chart-wrapper" data-chart-context-id="chart-xauusd-m15">
          <div className="tv-lightweight-charts">
            <table>
              <tbody>
                <tr>
                  <td />
                  <td />
                  <td data-testid="right-price-axis" />
                </tr>
                <tr data-testid="bottom-time-axis">
                  <td />
                  <td />
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>,
    );

    const workspace = container.firstElementChild as HTMLElement;
    const toolbar = screen.getByTestId('favorite-drawing-tools-toolbar');
    const chartWrapper = container.querySelector<HTMLElement>('.rtx-chart-wrapper')!;
    const tvHost = container.querySelector<HTMLElement>('.tv-lightweight-charts')!;
    const priceAxisCell = screen.getByTestId('right-price-axis');
    const timeAxisRow = screen.getByTestId('bottom-time-axis');

    let chartBottom = 570;

    vi.spyOn(workspace, 'getBoundingClientRect').mockReturnValue({
      top: 40, bottom: 740, left: 0, right: 1200, width: 1200, height: 700, x: 0, y: 40, toJSON: () => {},
    });
    // Market Watch occupies 0..280; chart sits at 280..1200, top 70..chartBottom.
    vi.spyOn(chartWrapper, 'getBoundingClientRect').mockImplementation(() => ({
      top: 70, bottom: chartBottom, left: 280, right: 1200, width: 920, height: chartBottom - 70, x: 280, y: 70, toJSON: () => {},
    }));
    vi.spyOn(tvHost, 'getBoundingClientRect').mockImplementation(() => ({
      top: 70, bottom: chartBottom, left: 280, right: 1200, width: 920, height: chartBottom - 70, x: 280, y: 70, toJSON: () => {},
    }));
    vi.spyOn(priceAxisCell, 'getBoundingClientRect').mockReturnValue({
      top: 70, bottom: 544, left: 1128, right: 1200, width: 72, height: 474, x: 1128, y: 70, toJSON: () => {},
    });
    vi.spyOn(timeAxisRow, 'getBoundingClientRect').mockReturnValue({
      top: 544, bottom: 570, left: 280, right: 1200, width: 920, height: 26, x: 280, y: 544, toJSON: () => {},
    });
    vi.spyOn(toolbar, 'getBoundingClientRect').mockReturnValue({
      top: 458, bottom: 494, left: 594, right: 814, width: 220, height: 36, x: 594, y: 458, toJSON: () => {},
    });

    act(() => {
      window.dispatchEvent(new Event('resize'));
    });

    // Plot area = 280..(1200 - 72 = 1128) => width 848 => centered x = 280 + (848 - 220) / 2 = 594px.
    // Chart bottom relative to workspace = 570 - 40 = 530px; above time axis (26) + gap (10) + bar (36) => y = 458px.
    expect(toolbar.style.left).toBe('594px');
    expect(toolbar.style.top).toBe('458px');

    // When whatever is below the chart changes (e.g. bottom Trade dock grows or shrinks, or Replay docks),
    // the default Favorites bar stays anchored at the exact same spot inside the chart above its time axis.
    chartBottom = 430;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    // Chart bottom relative to workspace = 430 - 40 = 390px => y = 390 - 26 - 10 - 36 = 318px.
    expect(toolbar.style.left).toBe('594px');
    expect(toolbar.style.top).toBe('318px');

    chartBottom = 740;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    // Bottom dock closed (chart reaches workspace bottom 700px) => y = 700 - 26 - 10 - 36 = 628px.
    expect(toolbar.style.left).toBe('594px');
    expect(toolbar.style.top).toBe('628px');

    // Dragged custom position overrides default until Reset Layout restores the default position.
    act(() => {
      useFavoriteDrawingToolsStore.getState().setPosition({ x: 320, y: 90 });
    });
    expect(toolbar.style.left).toBe('320px');
    expect(toolbar.style.top).toBe('90px');

    chartBottom = 570;
    act(() => {
      resetWorkspaceLayout();
    });
    expect(useFavoriteDrawingToolsStore.getState().position).toBeNull();
    expect(toolbar.style.left).toBe('594px');
    expect(toolbar.style.top).toBe('458px');
  });

  it('opens the All-Tools Favorites picker from the horizontal Favorites bar so users can search, add/remove any tool, and recover from 0 favorites', () => {
    act(() => {
      useFavoriteDrawingToolsStore.setState({ toolbarVisible: true });
      useReplayStore.setState({
        activePanelId: PANEL_ID,
        symbol: 'XAUUSD',
        timeframe: 'M15',
        status: 'paused',
        cursorSec: 1_700_000_400,
      });
    });

    render(<WorkspaceHarness />);

    // Click the star button on the horizontal Favorites bar -> opens All-Tools picker showing all drawing categories.
    fireEvent.click(screen.getByTestId('favorite-drawing-tools-picker-trigger'));
    const picker = screen.getByTestId('favorite-drawing-tools-picker');
    expect(picker).toBeInTheDocument();
    expect(screen.getByTestId('favorite-drawing-tools-picker-count')).toHaveTextContent('5');

    // Verify all major tool categories are listed in the chooser.
    expect(within(picker).getByRole('region', { name: 'Forecasting and measurement tools' })).toBeInTheDocument();
    expect(within(picker).getByRole('region', { name: 'Trend Line Tools' })).toBeInTheDocument();
    expect(within(picker).getByRole('region', { name: 'Brushes, arrows, and shapes' })).toBeInTheDocument();
    expect(within(picker).getByRole('region', { name: 'Gann and Fibonacci tools' })).toBeInTheDocument();
    expect(within(picker).getByRole('region', { name: 'Chart patterns' })).toBeInTheDocument();
    expect(within(picker).getByRole('region', { name: 'Annotation tools' })).toBeInTheDocument();

    // Add Fib retracement from the All-Tools picker -> appears immediately on the horizontal bar.
    fireEvent.click(screen.getByTestId('favorite-picker-option-fibonacci:fib_retracement'));
    expect(screen.getByTestId('favorite-drawing-tool-fibonacci:fib_retracement')).toBeInTheDocument();
    expect(screen.getByTestId('favorite-drawing-tools-picker-count')).toHaveTextContent('6');

    // Search filters tools cleanly.
    const searchInput = screen.getByTestId('favorite-drawing-tools-picker-search');
    fireEvent.change(searchInput, { target: { value: 'ray' } });
    expect(screen.getByTestId('favorite-picker-option-trendline:ray')).toBeInTheDocument();
    expect(screen.queryByTestId('favorite-picker-option-shapes:rectangle')).not.toBeInTheDocument();
    fireEvent.change(searchInput, { target: { value: '' } });

    // Remove all favorites -> picker stays open to allow re-adding/resetting while bottom-left star hides.
    for (const key of [
      'measure:long_position',
      'measure:short_position',
      'trendline:trendline',
      'hline:horizontal_line',
      'shapes:rectangle',
      'fibonacci:fib_retracement',
    ]) {
      fireEvent.click(screen.getByTestId(`favorite-picker-option-${key}`));
    }
    expect(screen.queryByTestId('drawing-rail-favorites-toggle')).not.toBeInTheDocument();
    expect(screen.getByTestId('favorite-drawing-tools-picker-count')).toHaveTextContent('0');

    // Reset defaults button restores the 5 default tools cleanly!
    fireEvent.click(screen.getByTestId('favorite-drawing-tools-picker-reset'));
    expect(screen.getByTestId('favorite-drawing-tools-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('favorite-drawing-tools-picker-count')).toHaveTextContent('5');
  });

  it('also lets users open the All-Tools picker directly from the horizontal Favorites bar and remove tools from the left drawing rail', () => {
    act(() => {
      useFavoriteDrawingToolsStore.setState({ toolbarVisible: true });
      useReplayStore.setState({
        activePanelId: PANEL_ID,
        symbol: 'XAUUSD',
        timeframe: 'M15',
        status: 'paused',
        cursorSec: 1_700_000_400,
      });
    });

    const { rerender } = render(<WorkspaceHarness />);

    // Open All-Tools picker directly from the star button on the horizontal Favorites bar.
    fireEvent.click(screen.getByTestId('favorite-drawing-tools-picker-trigger'));
    expect(screen.getByTestId('favorite-drawing-tools-picker')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('favorite-drawing-tools-picker-close'));
    expect(screen.queryByTestId('favorite-drawing-tools-picker')).not.toBeInTheDocument();

    // Unfavorite Trendline from the left rail flyout -> immediately removed from horizontal bar.
    fireEvent.click(screen.getByRole('button', { name: /Trend Line Tools$/i }));
    const trendMenu = screen.getByRole('menu', { name: 'Lines, channels, and pitchforks' });
    fireEvent.click(within(trendMenu).getByRole('button', { name: 'Remove Trendline from favorites' }));
    expect(screen.queryByTestId('favorite-drawing-tool-trendline:trendline')).not.toBeInTheDocument();

    // Hide the left drawing sidebar during Replay -> horizontal Favorites bar remains visible & functional!
    act(() => {
      useDrawingSidebarStore.setState({ visible: false });
    });
    rerender(<WorkspaceHarness />);

    expect(screen.queryByRole('toolbar', { name: /Drawing tools for XAUUSD/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('favorite-drawing-tools-toolbar')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('favorite-drawing-tool-measure:short_position'));
    expect(commandBus.getHistory().at(-1)).toMatchObject({
      type: 'SELECT_TOOL',
      payload: {
        tool: 'measure',
        subtype: 'short_position',
        targetContextId: 'chart-xauusd-m15',
      },
    });
  });

  it('persists dragged position and appends re-favorited tools to the rightmost end', () => {
    act(() => {
      useReplayStore.setState({
        activePanelId: PANEL_ID,
        symbol: 'XAUUSD',
        timeframe: 'M15',
        status: 'paused',
        cursorSec: 1_700_000_400,
      });
      useFavoriteDrawingToolsStore.setState({
        favorites: ['trendline:trendline', 'measure:long_position'],
        hasCustomized: true,
        toolbarVisible: true,
        position: { x: 20, y: 50 },
      });
    });

    render(<WorkspaceHarness />);

    const dragHandle = screen.getByTestId('favorite-drawing-tools-drag-handle');
    fireEvent.pointerDown(dragHandle, { clientX: 25, clientY: 55, button: 0 });
    fireEvent.pointerMove(window, { clientX: 125, clientY: 135 });
    fireEvent.pointerUp(window, { clientX: 125, clientY: 135 });

    expect(useFavoriteDrawingToolsStore.getState().position).toEqual({ x: 120, y: 130 });

    act(() => {
      useFavoriteDrawingToolsStore.getState().toggleFavorite('trendline:trendline');
      useFavoriteDrawingToolsStore.getState().toggleFavorite('trendline:trendline');
    });
    expect(useFavoriteDrawingToolsStore.getState().favorites).toEqual([
      'measure:long_position',
      'trendline:trendline',
    ]);
  });

  it('clears pending armed favorite tool when exiting Replay so live chart clicks never re-arm it', () => {
    act(() => {
      useFavoriteDrawingToolsStore.setState({ toolbarVisible: true });
      useReplayStore.setState({
        activePanelId: PANEL_ID,
        symbol: 'XAUUSD',
        timeframe: 'M15',
        status: 'paused',
        cursorSec: 1_700_000_400,
      });
    });

    render(
      <div className="rtx-chart-wrapper" data-chart-context-id="chart-xauusd-m15">
        <WorkspaceHarness />
        <div data-testid="chart-surface" />
      </div>,
    );

    // Arm Trendline from Replay favorites bar, then exit Replay without clicking chart.
    fireEvent.click(screen.getByTestId('favorite-drawing-tool-trendline:trendline'));
    const countBeforeExit = commandBus.getHistory().length;

    act(() => {
      useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    });

    // Clicking the live chart after exiting Replay must NOT dispatch SELECT_TOOL again.
    fireEvent.pointerDown(screen.getByTestId('chart-surface'), { button: 0 });
    expect(commandBus.getHistory()).toHaveLength(countBeforeExit);
  });

  it('migrates stale persisted v1/v2 favorites to the 5 default tools with toolbar hidden by default', async () => {
    localStorage.setItem(
      FAVORITE_DRAWING_TOOLS_STORAGE_KEY,
      JSON.stringify({
        state: {
          favorites: [
            'trendline:trend_angle',
            'pattern:head_and_shoulders',
            'pattern:abcd_pattern',
            'pattern:three_drives_pattern',
            'pattern:elliott_impulse_wave',
          ],
          hasCustomized: true,
          toolbarVisible: true,
          position: { x: 40, y: 80 },
        },
        version: 2,
      }),
    );

    await act(async () => {
      await useFavoriteDrawingToolsStore.persist.rehydrate();
    });

    expect(useFavoriteDrawingToolsStore.getState().favorites).toEqual([
      'measure:long_position',
      'measure:short_position',
      'trendline:trendline',
      'hline:horizontal_line',
      'shapes:rectangle',
    ]);
    expect(useFavoriteDrawingToolsStore.getState().hasCustomized).toBe(false);
    expect(useFavoriteDrawingToolsStore.getState().toolbarVisible).toBe(false);
    expect(useFavoriteDrawingToolsStore.getState().position).toEqual({ x: 40, y: 80 });
  });

  it('migrates persisted v3 state to toolbar hidden by default while preserving customized favorites, and persists v4 opt-in', async () => {
    localStorage.setItem(
      FAVORITE_DRAWING_TOOLS_STORAGE_KEY,
      JSON.stringify({
        state: {
          favorites: ['trendline:trendline', 'shapes:rectangle'],
          hasCustomized: true,
          toolbarVisible: true,
          position: { x: 64, y: 92 },
        },
        version: 3,
      }),
    );

    await act(async () => {
      await useFavoriteDrawingToolsStore.persist.rehydrate();
    });

    expect(useFavoriteDrawingToolsStore.getState().favorites).toEqual([
      'trendline:trendline',
      'shapes:rectangle',
    ]);
    expect(useFavoriteDrawingToolsStore.getState().hasCustomized).toBe(true);
    expect(useFavoriteDrawingToolsStore.getState().toolbarVisible).toBe(false);
    expect(useFavoriteDrawingToolsStore.getState().position).toEqual({ x: 64, y: 92 });

    // Once opted in under v4, toolbarVisible: true persists across reloads.
    localStorage.setItem(
      FAVORITE_DRAWING_TOOLS_STORAGE_KEY,
      JSON.stringify({
        state: {
          favorites: ['trendline:trendline', 'shapes:rectangle'],
          hasCustomized: true,
          toolbarVisible: true,
          position: { x: 64, y: 92 },
        },
        version: 4,
      }),
    );

    await act(async () => {
      await useFavoriteDrawingToolsStore.persist.rehydrate();
    });

    expect(useFavoriteDrawingToolsStore.getState().toolbarVisible).toBe(true);
  });

  it('keeps the Favorites picker compact, scrollable, and flips above the bar when near the Replay toolbar', () => {
    act(() => {
      useFavoriteDrawingToolsStore.setState({ toolbarVisible: true });
      useReplayStore.setState({
        activePanelId: PANEL_ID,
        symbol: 'XAUUSD',
        timeframe: 'M15',
        status: 'paused',
        cursorSec: 1_700_000_400,
      });
    });

    const { container } = render(<WorkspaceHarness />);
    const workspace = container.firstElementChild as HTMLElement;
    const toolbar = screen.getByTestId('favorite-drawing-tools-toolbar');
    const replayBar = screen.getByTestId('bar-replay-toolbar');
    const trigger = screen.getByTestId('favorite-drawing-tools-picker-trigger');

    // Simulate chart workspace (top 40..640) with Replay bar docked at top=420,
    // and floating Favorites bar dragged down to top=280..316 (only ~94px space below vs ~222px above).
    vi.spyOn(workspace, 'getBoundingClientRect').mockReturnValue({
      top: 40, bottom: 640, left: 0, right: 1000, width: 1000, height: 600, x: 0, y: 40, toJSON: () => {},
    });
    vi.spyOn(replayBar, 'getBoundingClientRect').mockReturnValue({
      top: 420, bottom: 456, left: 0, right: 1000, width: 1000, height: 36, x: 0, y: 420, toJSON: () => {},
    });
    vi.spyOn(toolbar, 'getBoundingClientRect').mockReturnValue({
      top: 280, bottom: 316, left: 300, right: 520, width: 220, height: 36, x: 300, y: 280, toJSON: () => {},
    });
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      top: 283, bottom: 313, left: 486, right: 516, width: 30, height: 30, x: 486, y: 283, toJSON: () => {},
    });

    fireEvent.click(trigger);

    const picker = screen.getByTestId('favorite-drawing-tools-picker');
    expect(picker).toHaveAttribute('data-placement', 'above');
    expect(picker).toHaveAttribute('data-align', 'right');
    expect(Number.parseInt(picker.style.maxHeight, 10)).toBeLessThanOrEqual(222);
    expect(Number.parseInt(picker.style.maxHeight, 10)).toBeGreaterThanOrEqual(148);
  });

  it('unselects an already-active drawing tool when clicked again on the Favorites toolbar and stays synced with the rail', () => {
    act(() => {
      useFavoriteDrawingToolsStore.setState({ toolbarVisible: true });
    });

    render(<WorkspaceHarness />);

    const trendBtn = screen.getByTestId('favorite-drawing-tool-trendline:trendline');
    const rectBtn = screen.getByTestId('favorite-drawing-tool-shapes:rectangle');
    const trendRailBtn = screen.getByRole('button', { name: /Trend Line Tools$/i });

    // First click arms Trendline.
    fireEvent.click(trendBtn);
    expect(trendBtn).toHaveAttribute('data-active', 'true');
    expect(trendBtn).toHaveAttribute('aria-pressed', 'true');
    expect(trendRailBtn).toHaveAttribute('data-active', 'true');
    expect(commandBus.getHistory().at(-1)).toEqual({
      type: 'SELECT_TOOL',
      payload: {
        tool: 'trendline',
        subtype: 'trendline',
        targetContextId: 'chart-xauusd-m15',
      },
    });

    // Second click on the same active button unselects it and returns to cursor mode.
    fireEvent.click(trendBtn);
    expect(trendBtn).toHaveAttribute('data-active', 'false');
    expect(trendBtn).toHaveAttribute('aria-pressed', 'false');
    expect(trendRailBtn).toHaveAttribute('data-active', 'false');
    expect(commandBus.getHistory().at(-1)).toEqual({
      type: 'SELECT_TOOL',
      payload: {
        tool: 'cursor',
        targetContextId: 'chart-xauusd-m15',
      },
    });

    // Clicking a different tool switches cleanly instead of unselecting.
    fireEvent.click(trendBtn);
    expect(trendBtn).toHaveAttribute('data-active', 'true');
    fireEvent.click(rectBtn);
    expect(trendBtn).toHaveAttribute('data-active', 'false');
    expect(rectBtn).toHaveAttribute('data-active', 'true');
    expect(commandBus.getHistory().at(-1)).toEqual({
      type: 'SELECT_TOOL',
      payload: {
        tool: 'shapes',
        subtype: 'rectangle',
        targetContextId: 'chart-xauusd-m15',
      },
    });

    // Clicking the newly active tool unselects it too.
    fireEvent.click(rectBtn);
    expect(rectBtn).toHaveAttribute('data-active', 'false');
    expect(commandBus.getHistory().at(-1)).toEqual({
      type: 'SELECT_TOOL',
      payload: {
        tool: 'cursor',
        targetContextId: 'chart-xauusd-m15',
      },
    });

    // Selecting via legacy subtype-less command (e.g. shortcut/menu) also toggles off cleanly.
    act(() => {
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: { tool: 'trendline', targetContextId: 'chart-xauusd-m15' },
      });
    });
    expect(trendBtn).toHaveAttribute('data-active', 'true');
    fireEvent.click(trendBtn);
    expect(trendBtn).toHaveAttribute('data-active', 'false');
    expect(commandBus.getHistory().at(-1)).toEqual({
      type: 'SELECT_TOOL',
      payload: {
        tool: 'cursor',
        targetContextId: 'chart-xauusd-m15',
      },
    });
  });
});
