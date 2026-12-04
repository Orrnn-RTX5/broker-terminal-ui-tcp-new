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

describe('Favorites drawing tools toolbar (live + Replay), top-right chart placement & All-Tools picker', () => {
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

  it('positions the floating Favorites bar by default at the top-right of the chart beside the price axis (never over Market Watch)', () => {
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
              </tbody>
            </table>
          </div>
        </div>
      </div>,
    );

    const workspace = container.firstElementChild as HTMLElement;
    const toolbar = screen.getByTestId('favorite-drawing-tools-toolbar');
    const chartWrapper = container.querySelector<HTMLElement>('.rtx-chart-wrapper')!;
    const priceAxisCell = screen.getByTestId('right-price-axis');

    vi.spyOn(workspace, 'getBoundingClientRect').mockReturnValue({
      top: 40, bottom: 740, left: 0, right: 1200, width: 1200, height: 700, x: 0, y: 40, toJSON: () => {},
    });
    // Market Watch occupies 0..280; chart sits at 280..1200, top 70..570 (30px below workspace top).
    vi.spyOn(chartWrapper, 'getBoundingClientRect').mockReturnValue({
      top: 70, bottom: 570, left: 280, right: 1200, width: 920, height: 500, x: 280, y: 70, toJSON: () => {},
    });
    vi.spyOn(priceAxisCell, 'getBoundingClientRect').mockReturnValue({
      top: 70, bottom: 570, left: 1128, right: 1200, width: 72, height: 500, x: 1128, y: 70, toJSON: () => {},
    });
    vi.spyOn(toolbar, 'getBoundingClientRect').mockReturnValue({
      top: 80, bottom: 116, left: 896, right: 1116, width: 220, height: 36, x: 896, y: 80, toJSON: () => {},
    });

    act(() => {
      window.dispatchEvent(new Event('resize'));
    });

    // Expected x = chartRight(1200) - (priceAxis(72) + gap(12)) - barWidth(220) = 896px.
    // Expected y = chartTopRelative(30) + topOffset(10) = 40px.
    expect(toolbar.style.left).toBe('896px');
    expect(toolbar.style.top).toBe('40px');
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
});
