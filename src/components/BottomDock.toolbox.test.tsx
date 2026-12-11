// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BottomDock, ToolboxTab } from './BottomDock';
import { getTerminalShortcutHint, runTerminalShortcutAction } from '../services/shortcutCatalog';
import { acknowledgeBottomDockTab, getRequestedBottomDockTab, openBottomDockTab } from '../services/bottomDockNavigation';
import { useDockLayoutStore } from '../store/useDockLayoutStore';
import { DockManager } from '../services/dockManager';
import { MARKET_ORDER_PLACEMENT_STATE_EVENT, type MarketOrderPlacementState } from '../services/marketOrderPlacementEvents';

vi.mock('./layout/JournalTab', () => ({
  JournalTab: () => <div>Journal entries</div>,
}));
vi.mock('./layout/CalendarTab', () => ({
  CalendarTab: () => <div data-testid="calendar-tab">Economic Calendar</div>,
}));

vi.mock('../services/shortcutCatalog', async importOriginal => ({
  ...await importOriginal<typeof import('../services/shortcutCatalog')>(),
  runTerminalShortcutAction: vi.fn(),
}));
vi.mock('../hooks/useToolboxTradeData', () => ({
  useToolboxTradeData: () => ({
    account: null, positions: [], pendingPositions: [], loading: false, error: null,
    login: null, restBaseUrl: '', wsUrl: '', wsState: 'connected', lastRestAt: null,
    lastWsAt: null, debug: [], refresh: vi.fn(), removePosition: vi.fn(), removePositionsByMode: vi.fn(),
  }),
}));

// openBottomDockTab routes Terminal-level tabs (History/Toolbox/Calendar/Historical Data).
const requestDockSurfaceTab = (tab: 'Trade' | 'Exposure' | 'Mailbox' | 'Calendar') => {
  window.dispatchEvent(new CustomEvent('rtx:open-bottom-dock-tab', { detail: { tab } }));
};

const originalLayout = useDockLayoutStore.getState().layout;
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  useDockLayoutStore.getState().setLayout(originalLayout);
  const pending = getRequestedBottomDockTab();
  if (pending) acknowledgeBottomDockTab(pending);
  vi.clearAllMocks();
});

describe('Toolbox utility commands', () => {
  it.each(['Journal', 'Toolbox'] as const)('keeps %s selected throughout order placement and confirmation', async tab => {
    const { container } = render(<BottomDock height={300} onClosePosition={vi.fn()} onModifyPosition={vi.fn()} />);
    fireEvent.click(screen.getByText(tab, { selector: '.rtx-dock-tab' }));
    if (tab === 'Journal') expect(await screen.findByText('Journal entries')).toBeVisible();

    const selectedTab = screen.getByText(tab, { selector: '.rtx-dock-tab' });
    const statuses: MarketOrderPlacementState[] = ['pending', 'accepted', 'processing', 'filled', 'confirmed', 'rejected', 'expired', 'failed'];
    for (const status of statuses) {
      act(() => {
        window.dispatchEvent(new CustomEvent(MARKET_ORDER_PLACEMENT_STATE_EVENT, {
          detail: { status, clientOrderId: 'navigation-test-order', login: 1, sessionScope: 'navigation-test-session', provisionalTicket: -1 },
        }));
      });
      expect(selectedTab).toHaveClass('active-tab');
      expect(container.querySelector('.rtx-trade-tab')).not.toBeVisible();
    }

    act(() => window.dispatchEvent(new CustomEvent('rtx:new-trade-placed')));
    expect(selectedTab).toHaveClass('active-tab');
    expect(container.querySelector('.rtx-trade-tab')).not.toBeVisible();
    if (tab === 'Journal') expect(screen.getByText('Journal entries')).toBeVisible();

    fireEvent.click(screen.getByText('Trade', { selector: '.rtx-dock-tab' }));
    expect(screen.getByText('Trade', { selector: '.rtx-dock-tab' })).toHaveClass('active-tab');
    expect(container.querySelector('.rtx-trade-tab')).toBeVisible();
  });

  it('mounts optional Toolbox, Exposure, Mailbox, and Calendar content on first activation and retains their surfaces', async () => {
    const { container } = render(<BottomDock height={300} onClosePosition={vi.fn()} onModifyPosition={vi.fn()} />);
    expect(screen.queryByTitle('Cascade')).not.toBeInTheDocument();
    expect(container.querySelector('.rtx-exposure-tab')).toBeNull();
    expect(screen.queryByTestId('mailbox-tab')).toBeNull();
    expect(screen.queryByTestId('calendar-tab')).toBeNull();
    expect(container.querySelector('.rtx-trade-tab')).toBeInTheDocument();

    act(() => openBottomDockTab('Toolbox'));
    const toolboxCommand = screen.getByTitle('Cascade');
    expect(toolboxCommand).toBeVisible();
    fireEvent.click(toolboxCommand);
    expect(runTerminalShortcutAction).toHaveBeenLastCalledWith('window.cascade');

    const exposureTab = screen.getByRole('button', { name: /Exposure/ });
    expect(exposureTab).toBeEnabled();
    fireEvent.click(exposureTab);
    expect(container.querySelector('.rtx-exposure-tab')).toBeVisible();
    expect(toolboxCommand).not.toBeVisible();

    const mailboxTab = screen.getByRole('button', { name: 'Mailbox — Broker mailbox messages' });
    expect(mailboxTab).toBeEnabled();
    expect(mailboxTab).not.toHaveClass('rtx-dock-tab--locked');
    await act(async () => { fireEvent.click(mailboxTab); });
    const mailboxSurface = await screen.findByTestId('mailbox-tab', undefined, { timeout: 4000 });
    expect(mailboxSurface).toBeVisible();
    expect(container.querySelector('.rtx-exposure-tab')).not.toBeVisible();

    const calendarTab = screen.getByRole('button', { name: 'Calendar — Economic calendar events' });
    expect(calendarTab).toBeEnabled();
    expect(calendarTab).not.toHaveClass('rtx-dock-tab--locked');
    await act(async () => { fireEvent.click(calendarTab); });
    const calendarSurface = await screen.findByTestId('calendar-tab', undefined, { timeout: 4000 });
    expect(calendarSurface).toBeVisible();
    expect(mailboxSurface).not.toBeVisible();

    act(() => requestDockSurfaceTab('Trade'));
    expect(toolboxCommand).toBeInTheDocument();
    expect(toolboxCommand).not.toBeVisible();
    expect(mailboxSurface).toBeInTheDocument();
    expect(mailboxSurface).not.toBeVisible();
    expect(calendarSurface).toBeInTheDocument();
    expect(calendarSurface).not.toBeVisible();
    act(() => requestDockSurfaceTab('Mailbox'));
    expect(mailboxSurface).toBeVisible();
    act(() => openBottomDockTab('Toolbox'));
    expect(screen.getByTitle('Cascade')).toBe(toolboxCommand);
  });

  it('uses the executable shortcut catalog for every enabled tool', () => {
    render(<ToolboxTab />);
    const tools = [
      ['New Order', 'tools.new-order'], ['Depth of Market', 'view.depth-of-market'],
      ['One Click Trading', 'trading.toggle-one-click'], ['Order History', 'trading.order-history'],
      ['Market Watch', 'view.market-watch'], ['Data Window', 'view.data-window'],
      ['Navigator', 'view.navigator'], ['Terminal', 'view.terminal'], ['Toolbox', 'view.toolbox'],
      ['Bar Chart', 'charts.bar-chart'], ['Candlesticks', 'charts.candlestick'],
      ['Line Chart', 'charts.line-chart'], ['Area Chart', 'charts.area-chart'],
      ['Indicators', 'charts.indicator-list'], ['Objects', 'charts.object-list'],
      ['History Center', 'tools.history-center'], ['Options', 'tools.options'],
      ['Tile Windows', 'window.tile'], ['Cascade', 'window.cascade'],
      ['Tile Horizontally', 'window.tile-horizontal'], ['Tile Vertically', 'window.tile-vertical'],
      ['Help Topics', 'help.shortcuts'],
    ];
    for (const [label, id] of tools) {
      const button = screen.getByTitle(label);
      expect(button).toBeEnabled();
      expect(getTerminalShortcutHint(id)).not.toBe('');
      expect(button).toHaveTextContent(getTerminalShortcutHint(id));
      fireEvent.click(button);
      expect(runTerminalShortcutAction).toHaveBeenLastCalledWith(id);
    }
    expect(runTerminalShortcutAction).toHaveBeenCalledTimes(tools.length);
  });

  it('keeps backend-only utilities and unconfigured documentation locked', () => {
    render(<ToolboxTab />);
    for (const label of ['Strategy Tester', 'Global Variables', 'MetaEditor', 'Documentation', 'Market', 'Signals']) {
      const button = screen.getByRole('button', { name: label });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-description');
      fireEvent.click(button);
    }
    expect(runTerminalShortcutAction).not.toHaveBeenCalled();
  });

  it('selects a retained destination after the restored Terminal mounts, then handles later requests', () => {
    const manager = new DockManager();
    manager.removePanel('toolbox');
    useDockLayoutStore.getState().setLayout(manager.getLayout());
    openBottomDockTab('Toolbox');
    render(<React.StrictMode><BottomDock height={300} onClosePosition={vi.fn()} onModifyPosition={vi.fn()} /></React.StrictMode>);
    expect(screen.getByText('Toolbox', { selector: '.rtx-dock-tab' })).toHaveClass('active-tab');
    expect(screen.getByTitle('Cascade')).toBeEnabled();
    expect(getRequestedBottomDockTab()).toBeNull();
    act(() => openBottomDockTab('History'));
    expect(screen.getByText('History', { selector: '.rtx-dock-tab' })).toHaveClass('active-tab');
    expect(getRequestedBottomDockTab()).toBeNull();
  });

  it('switches between Flex, Grid, and Table views and executes commands in every view without unknown icons', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      render(<ToolboxTab />);
      expect(screen.getByTestId('toolbox-view-grid')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(screen.getByRole('button', { name: 'Flex view' }));
      expect(screen.getByTestId('toolbox-view-flex')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Flex view' })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByTitle('New Order'));
      expect(runTerminalShortcutAction).toHaveBeenLastCalledWith('tools.new-order');
      expect(screen.getByTitle('New Order')).toHaveAttribute('data-selected', 'true');

      fireEvent.click(screen.getByRole('button', { name: 'Table view' }));
      expect(screen.getByTestId('toolbox-view-table')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Table view' })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByTitle('Cascade'));
      expect(runTerminalShortcutAction).toHaveBeenLastCalledWith('window.cascade');
      expect(screen.getByText(/Executed: Cascade/)).toBeInTheDocument();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('filters commands via History-style category tabs and inline search with reset', () => {
    render(<ToolboxTab />);
    const tradingTab = screen.getByRole('tab', { name: 'Trading' });
    fireEvent.click(tradingTab);
    expect(tradingTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTitle('New Order')).toBeInTheDocument();
    expect(screen.queryByTitle('Cascade')).not.toBeInTheDocument();

    // Clicking active category toggles back to All (matching History period filters).
    fireEvent.click(tradingTab);
    expect(screen.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTitle('Cascade')).toBeInTheDocument();

    const searchInput = screen.getByRole('textbox', { name: 'Filter toolbox commands' });
    fireEvent.change(searchInput, { target: { value: 'Alt+B' } });
    expect(screen.getByTitle('Depth of Market')).toBeInTheDocument();
    expect(screen.queryByTitle('Cascade')).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'no-such-command' } });
    expect(screen.getByRole('status')).toHaveTextContent('No commands match the current filter');
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(screen.getByTitle('Cascade')).toBeInTheDocument();
  });
});
