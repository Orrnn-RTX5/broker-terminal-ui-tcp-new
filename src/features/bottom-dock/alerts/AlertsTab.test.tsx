// @vitest-environment jsdom
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitBrokerAccountSessionScope } from '../../../services/brokerSession';
import { getCurrentBrokerAccountSessionScopeKey } from '../sessionScope';
import { DEFAULT_ALERT_MT5_METADATA } from '../../../services/alertsService';
import {
  createLocalTimeAlert,
  evaluateServerPriceAlerts,
  resetServerPriceAlertMonitorForTests,
  useServerPriceAlertMonitor,
} from '../../../services/serverPriceAlertMonitor';
import { useNotificationStore } from '../../../store/useNotificationStore';
import {
  registerDailyChangePriceModes,
  resetDailyChangePriceModeRegistryForTests,
} from '../../../services/dailyChangePriceModeRegistry';
import { useAppStore } from '../../../store/useAppStore';

const { fetchMock, createMock, deleteMock, replaceMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  createMock: vi.fn(),
  deleteMock: vi.fn(),
  replaceMock: vi.fn(),
}));

vi.mock('../../../services/alertsService', async () => {
  const actual = await vi.importActual<typeof import('../../../services/alertsService')>('../../../services/alertsService');
  return {
    ...actual,
    fetchPriceAlerts: fetchMock,
    createPriceAlert: createMock,
    deletePriceAlert: deleteMock,
    replacePriceAlert: replaceMock,
  };
});

import { AlertsTab } from './AlertsTab';

describe('AlertsTab', () => {
  beforeEach(() => {
    localStorage.clear();
    resetServerPriceAlertMonitorForTests();
    useNotificationStore.setState({ notifications: [] });
    fetchMock.mockReset();
    createMock.mockReset();
    deleteMock.mockReset();
    replaceMock.mockReset();
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '9001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.test',
    });
    useAppStore.setState({
      isAuthenticated: true,
      isInvestorSession: false,
      selectedSymbol: 'EURUSD',
      ticks: {},
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('loads live alerts from /api/v2/alerts, creates a new alert, and deletes an alert', async () => {
    fetchMock.mockResolvedValueOnce([
      {
        id: 1,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.105,
        message: 'Breakout',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860000000,
      },
    ]);
    createMock.mockResolvedValueOnce({
      id: 2,
      symbol: 'XAUUSD',
      condition: 'below',
      price: 2600,
      message: 'Support',
      triggered: false,
      triggeredAt: null,
      createdAt: 1763860100000,
    });
    deleteMock.mockResolvedValueOnce({ id: 1, status: 'deleted' });

    render(<AlertsTab active />);

    expect(await screen.findByText('Breakout')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'New Alert' }));
    fireEvent.change(screen.getByLabelText('Alert symbol'), { target: { value: 'XAUUSD' } });
    fireEvent.change(screen.getByLabelText('Alert condition'), { target: { value: 'below' } });
    fireEvent.change(screen.getByLabelText('Target price'), { target: { value: '2600' } });
    fireEvent.change(screen.getByLabelText('Alert message'), { target: { value: 'Support' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));

    expect(await screen.findByText('Support')).toBeInTheDocument();
    expect(createMock).toHaveBeenCalledWith({
      symbol: 'XAUUSD',
      condition: 'below',
      price: 2600,
      message: 'Support',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete alert 1' }));
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith(1);
    });
    await waitFor(() => {
      expect(screen.queryByText('Breakout')).not.toBeInTheDocument();
    });
  });

  it('shows an honest empty state when no alerts exist', async () => {
    fetchMock.mockResolvedValueOnce([]);
    render(<AlertsTab active />);
    expect(await screen.findByRole('status')).toHaveTextContent('No price alerts configured');
  });

  it('prompts unauthenticated sessions without calling the alerts endpoint', () => {
    useAppStore.setState({ isAuthenticated: false });
    render(<AlertsTab active />);
    expect(screen.getByRole('status')).toHaveTextContent('Sign in to manage server price alerts');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores tick churn when inactive or create form is closed, and ignores price ticks for existing symbols when open', async () => {
    fetchMock.mockResolvedValueOnce([]);
    const onRender = vi.fn();

    const { rerender } = render(
      <Profiler id="alerts-tab" onRender={onRender}>
        <AlertsTab active={false} />
      </Profiler>,
    );

    const rendersWhileHidden = onRender.mock.calls.length;
    act(() => {
      useAppStore.setState({
        ticks: {
          EURUSD: { symbol: 'EURUSD', bid: 1.1, ask: 1.1002, spread: 2, timestamp: 1 },
        },
      });
    });
    expect(onRender).toHaveBeenCalledTimes(rendersWhileHidden);
    expect(fetchMock).not.toHaveBeenCalled();

    rerender(
      <Profiler id="alerts-tab" onRender={onRender}>
        <AlertsTab active />
      </Profiler>,
    );
    expect(await screen.findByRole('status')).toHaveTextContent('No price alerts configured');

    const rendersWithFormClosed = onRender.mock.calls.length;
    act(() => {
      useAppStore.setState({
        ticks: {
          EURUSD: { symbol: 'EURUSD', bid: 1.101, ask: 1.1012, spread: 2, timestamp: 2 },
          XAUUSD: { symbol: 'XAUUSD', bid: 2650, ask: 2650.5, spread: 50, timestamp: 2 },
        },
      });
    });
    expect(onRender).toHaveBeenCalledTimes(rendersWithFormClosed);

    fireEvent.click(screen.getByRole('button', { name: 'New Alert' }));
    const rendersAfterOpen = onRender.mock.calls.length;

    // Price updates for already-present symbols must not trigger re-renders
    act(() => {
      useAppStore.setState({
        ticks: {
          EURUSD: { symbol: 'EURUSD', bid: 1.102, ask: 1.1022, spread: 2, timestamp: 3 },
          XAUUSD: { symbol: 'XAUUSD', bid: 2651, ask: 2651.5, spread: 50, timestamp: 3 },
        },
      });
    });
    expect(onRender).toHaveBeenCalledTimes(rendersAfterOpen);

    // Adding a brand-new symbol updates the symbol datalist once
    act(() => {
      useAppStore.setState({
        ticks: {
          EURUSD: { symbol: 'EURUSD', bid: 1.102, ask: 1.1022, spread: 2, timestamp: 4 },
          XAUUSD: { symbol: 'XAUUSD', bid: 2651, ask: 2651.5, spread: 50, timestamp: 4 },
          GBPUSD: { symbol: 'GBPUSD', bid: 1.27, ask: 1.2702, spread: 2, timestamp: 4 },
        },
      });
    });
    expect(onRender).toHaveBeenCalledTimes(rendersAfterOpen + 1);
    const options = Array.from(document.querySelectorAll('#rtx-alerts-symbol-options option')).map((el) => el.getAttribute('value'));
    expect(options).toEqual(['EURUSD', 'XAUUSD', 'GBPUSD']);
  });

  it('resets scoped create-form draft when the committed session scope changes', async () => {
    fetchMock.mockResolvedValue([]);

    render(<AlertsTab active />);
    expect(await screen.findByRole('status')).toHaveTextContent('No price alerts configured');

    fireEvent.click(screen.getByRole('button', { name: 'New Alert' }));
    fireEvent.change(screen.getByLabelText('Alert symbol'), { target: { value: 'XAUUSD' } });
    fireEvent.change(screen.getByLabelText('Target price'), { target: { value: '2700' } });
    fireEvent.change(screen.getByLabelText('Alert message'), { target: { value: 'Account A draft' } });

    act(() => {
      commitBrokerAccountSessionScope({
        authenticated: true,
        accountId: '9002',
        brokerId: 'broker-a',
        serverUrl: 'https://broker-a.test',
      });
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByLabelText('Alert symbol')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'New Alert' }));
    expect(screen.getByLabelText('Alert symbol')).toHaveValue('EURUSD');
    expect(screen.getByLabelText('Target price')).toHaveValue(null);
    expect(screen.getByLabelText('Alert message')).toHaveValue('');
  });

  it('rejects numeric strings and symbols missing from the loaded broker catalog (NEW-BUG-I)', async () => {
    fetchMock.mockResolvedValue([]);
    registerDailyChangePriceModes([
      { symbol: 'EURUSD', digits: 5 },
      { symbol: 'XAUUSD', digits: 2 },
    ]);

    try {
      render(<AlertsTab active />);
      expect(await screen.findByRole('status')).toHaveTextContent('No price alerts configured');

      fireEvent.click(screen.getByRole('button', { name: 'New Alert' }));
      fireEvent.change(screen.getByLabelText('Alert symbol'), { target: { value: '0.50000' } });
      fireEvent.change(screen.getByLabelText('Target price'), { target: { value: '1.105' } });
      fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));

      expect(screen.getByRole('alert')).toHaveTextContent('Invalid or unknown symbol');
      expect(createMock).not.toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText('Alert symbol'), { target: { value: 'UNKNOWN_SYM' } });
      fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));

      expect(screen.getByRole('alert')).toHaveTextContent('Invalid or unknown symbol');
      expect(createMock).not.toHaveBeenCalled();
    } finally {
      resetDailyChangePriceModeRegistryForTests();
    }
  });

  it('triggers matching live alerts on tick evaluation and persists triggered status across refresh (BUG-0143)', async () => {
    const alertRow = {
      id: 42,
      symbol: 'BTCUSD',
      condition: 'below' as const,
      price: 60185.74,
      message: 'Drop watch',
      triggered: false,
      triggeredAt: null,
      createdAt: 1763860000000,
    };
    fetchMock.mockResolvedValue([alertRow]);

    render(<AlertsTab active />);
    expect(await screen.findByText('Drop watch')).toBeInTheDocument();
    expect(screen.getByText('Active', { selector: '.rtx-alerts-status' })).toBeInTheDocument();

    act(() => {
      evaluateServerPriceAlerts(`auth:${getCurrentBrokerAccountSessionScopeKey()}`, {
        BTCUSD: { bid: 59690, ask: 59700 },
      });
    });

    expect(await screen.findByText('Triggered', { selector: '.rtx-alerts-status' })).toBeInTheDocument();
    expect(useNotificationStore.getState().notifications.some((n) => n.title === 'Price Alert Triggered')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Triggered', { selector: '.rtx-alerts-status' })).toBeInTheDocument();
  });

  it('supports Enable/Disable toggle and inline Edit + right-click context menu (BUG-0144)', async () => {
    fetchMock.mockResolvedValueOnce([
      {
        id: 51,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.12,
        message: 'Initial note',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860000000,
      },
    ]);
    replaceMock.mockResolvedValueOnce({
      created: {
        id: 52,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.15,
        message: 'Updated note',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860200000,
      },
      deletedId: 51,
    });

    render(<AlertsTab active />);
    expect(await screen.findByText('Initial note')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Disable alert 51' }));
    expect(screen.getByText('Disabled', { selector: '.rtx-alerts-status' })).toBeInTheDocument();

    // Disabled alert does not trigger on matching tick.
    act(() => {
      evaluateServerPriceAlerts(`auth:${getCurrentBrokerAccountSessionScopeKey()}`, {
        EURUSD: { bid: 1.13, ask: 1.1302 },
      });
    });
    expect(screen.getByText('Disabled', { selector: '.rtx-alerts-status' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit alert 51' }));
    fireEvent.change(screen.getByLabelText('Target price'), { target: { value: '1.15' } });
    fireEvent.change(screen.getByLabelText('Alert message'), { target: { value: 'Updated note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Alert' }));

    expect(await screen.findByText('Updated note')).toBeInTheDocument();
    expect(replaceMock).toHaveBeenCalledWith(51, {
      symbol: 'EURUSD',
      condition: 'above',
      price: 1.15,
      message: 'Updated note',
    });
  });

  it('supports MT5 Source (Bid/Ask/Last), Action (Sound/Notification), Sound selector, Timeout, Max iterations, Expiration, and reload persistence', async () => {
    const futureExp = '2099-01-01T12:00:00';
    const createdAlert = {
      id: 77,
      symbol: 'EURUSD',
      condition: 'above' as const,
      price: 1.125,
      message: 'Ask breakout',
      triggered: false,
      triggeredAt: null,
      createdAt: 1763860500000,
    };
    fetchMock.mockResolvedValue([createdAlert]);
    createMock.mockResolvedValueOnce(createdAlert);

    const { unmount } = render(<AlertsTab active />);
    expect(await screen.findByText('Ask breakout')).toBeInTheDocument();

    // Open form to create a new alert with MT5 fields
    fetchMock.mockResolvedValueOnce([createdAlert]);
    fireEvent.click(screen.getByRole('button', { name: 'New Alert' }));

    const sourceSelect = screen.getByLabelText('Alert source');
    const actionSelect = screen.getByLabelText('Alert action');
    const soundSelect = screen.getByLabelText('Alert sound');

    expect(soundSelect).toBeEnabled();
    fireEvent.change(actionSelect, { target: { value: 'notification' } });
    expect(soundSelect).toBeDisabled();
    fireEvent.change(actionSelect, { target: { value: 'sound' } });
    expect(soundSelect).toBeEnabled();

    fireEvent.change(sourceSelect, { target: { value: 'ask' } });
    fireEvent.change(screen.getByLabelText('Alert symbol'), { target: { value: 'EURUSD' } });
    fireEvent.change(screen.getByLabelText('Alert condition'), { target: { value: 'above' } });
    fireEvent.change(screen.getByLabelText('Target price'), { target: { value: '1.125' } });
    fireEvent.change(soundSelect, { target: { value: 'ok' } });
    fireEvent.change(screen.getByLabelText('Alert expiration'), { target: { value: futureExp } });
    fireEvent.change(screen.getByLabelText('Alert timeout (seconds)'), { target: { value: '25' } });
    fireEvent.change(screen.getByLabelText('Max iterations'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Alert message'), { target: { value: 'Ask breakout' } });

    fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));

    expect(createMock).toHaveBeenCalledWith({
      symbol: 'EURUSD',
      condition: 'above',
      price: 1.125,
      message: 'Ask breakout',
    });

    expect(screen.getByText('Ask')).toBeInTheDocument();
    expect(screen.getByText('Sound (OK)')).toBeInTheDocument();
    expect(screen.getByText('0 / 3')).toBeInTheDocument();

    // Simulate reload: clear in-memory monitor cache and remount AlertsTab
    unmount();
    resetServerPriceAlertMonitorForTests();

    render(<AlertsTab active />);
    expect(await screen.findByText('Ask breakout')).toBeInTheDocument();
    expect(screen.getByText('Ask')).toBeInTheDocument();
    expect(screen.getByText('Sound (OK)')).toBeInTheDocument();
    expect(screen.getByText('0 / 3')).toBeInTheDocument();

    // Bid above target should NOT trigger an Ask alert; Ask >= target increments iterations to 1 / 3
    act(() => {
      evaluateServerPriceAlerts(`auth:${getCurrentBrokerAccountSessionScopeKey()}`, {
        EURUSD: { bid: 1.13, ask: 1.124 },
      });
    });
    expect(screen.getByText('0 / 3')).toBeInTheDocument();

    act(() => {
      evaluateServerPriceAlerts(`auth:${getCurrentBrokerAccountSessionScopeKey()}`, {
        EURUSD: { bid: 1.124, ask: 1.126 },
      });
    });
    expect(await screen.findByText('1 / 3')).toBeInTheDocument();
    expect(screen.getByText('Active', { selector: '.rtx-alerts-status' })).toBeInTheDocument();
  });

  it('creates, triggers, displays, and deletes client-side Time alerts without calling price-alert endpoints', async () => {
    fetchMock.mockResolvedValue([]);

    render(<AlertsTab active />);
    expect(await screen.findByRole('status')).toHaveTextContent('No price alerts configured');

    fireEvent.click(screen.getByRole('button', { name: 'New Alert' }));
    fireEvent.change(screen.getByLabelText('Alert source'), { target: { value: 'time' } });

    expect(screen.getByLabelText('Alert symbol')).toBeDisabled();
    expect(screen.getByLabelText('Alert condition')).toBeDisabled();
    const targetTimeInput = screen.getByLabelText('Target time');
    fireEvent.change(targetTimeInput, { target: { value: '2026-12-03T10:30:00' } });
    fireEvent.change(screen.getByLabelText('Alert action'), { target: { value: 'notification' } });
    fireEvent.change(screen.getByLabelText('Alert message'), { target: { value: 'London fix' } });

    fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));

    expect(await screen.findByText('London fix')).toBeInTheDocument();
    expect(createMock).not.toHaveBeenCalled();
    expect(screen.getByText('Time')).toBeInTheDocument();
    expect(screen.getByText('At')).toBeInTheDocument();
    expect(screen.getByText('Notification')).toBeInTheDocument();

    const targetMs = new Date(2026, 11, 3, 10, 30, 0).getTime();
    act(() => {
      evaluateServerPriceAlerts(`auth:${getCurrentBrokerAccountSessionScopeKey()}`, {}, targetMs + 1000);
    });
    expect(await screen.findByText('Triggered', { selector: '.rtx-alerts-status' })).toBeInTheDocument();
    expect(screen.getByText('1 / 1')).toBeInTheDocument();

    const deleteBtn = screen.getByRole('button', { name: /Delete alert -\d+/ });
    fireEvent.click(deleteBtn);
    await waitFor(() => {
      expect(screen.queryByText('London fix')).not.toBeInTheDocument();
    });
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('shows Expired status for past-expiration alerts and prevents triggering', async () => {
    fetchMock.mockResolvedValueOnce([]);
    createMock.mockResolvedValueOnce({
      id: 88,
      symbol: 'GBPUSD',
      condition: 'above',
      price: 1.3,
      message: 'Already expired',
      triggered: false,
      triggeredAt: null,
      createdAt: 1763860000000,
    });

    render(<AlertsTab active />);
    expect(await screen.findByRole('status')).toHaveTextContent('No price alerts configured');

    fireEvent.click(screen.getByRole('button', { name: 'New Alert' }));
    fireEvent.change(screen.getByLabelText('Alert symbol'), { target: { value: 'GBPUSD' } });
    fireEvent.change(screen.getByLabelText('Target price'), { target: { value: '1.30' } });
    fireEvent.change(screen.getByLabelText('Alert expiration'), { target: { value: '2020-01-01T00:00:00' } });
    fireEvent.change(screen.getByLabelText('Alert message'), { target: { value: 'Already expired' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));

    expect(await screen.findByText('Already expired')).toBeInTheDocument();
    expect(screen.getByText('Expired', { selector: '.rtx-alerts-status' })).toBeInTheDocument();

    act(() => {
      evaluateServerPriceAlerts(`auth:${getCurrentBrokerAccountSessionScopeKey()}`, {
        GBPUSD: { bid: 1.35, ask: 1.3502 },
      });
    });
    expect(screen.getByText('Expired', { selector: '.rtx-alerts-status' })).toBeInTheDocument();
  });

  it('enforces read-only guard in investor sessions and blocks all alert mutations', async () => {
    useAppStore.setState({ isAuthenticated: true, isInvestorSession: true });
    fetchMock.mockResolvedValueOnce([
      {
        id: 91,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.12,
        message: 'Read-only watch',
        triggered: false,
        triggeredAt: null,
        createdAt: 1763860000000,
      },
    ]);

    render(<AlertsTab active />);

    expect(await screen.findByText('Read-only watch')).toBeInTheDocument();
    const readOnlyBadge = screen.getByText('Read-Only');
    expect(readOnlyBadge).toHaveAttribute('role', 'status');
    expect(readOnlyBadge).toHaveAttribute('title', 'Read-only investor session');

    const newAlertBtn = screen.getByRole('button', { name: 'New Alert' });
    const toggleBtn = screen.getByRole('button', { name: 'Disable alert 91' });
    const editBtn = screen.getByRole('button', { name: 'Edit alert 91' });
    const deleteBtn = screen.getByRole('button', { name: 'Delete alert 91' });

    expect(newAlertBtn).toBeDisabled();
    expect(toggleBtn).toBeDisabled();
    expect(editBtn).toBeDisabled();
    expect(deleteBtn).toBeDisabled();

    fireEvent.click(newAlertBtn);
    fireEvent.click(toggleBtn);
    fireEvent.click(editBtn);
    fireEvent.click(deleteBtn);

    const row = screen.getByText('Read-only watch').closest('tr');
    expect(row).not.toBeNull();
    if (row) {
      fireEvent.doubleClick(row);
      fireEvent.contextMenu(row, { clientX: 120, clientY: 140 });
    }

    expect(screen.queryByLabelText('Alert symbol')).not.toBeInTheDocument();

    const editMenuItem = screen.getByText('Edit Alert').closest('[role="menuitem"]');
    const disableMenuItem = screen.getByText('Disable Alert').closest('[role="menuitem"]');
    const deleteMenuItem = screen.getByText('Delete Alert').closest('[role="menuitem"]');
    expect(editMenuItem).toHaveAttribute('aria-disabled', 'true');
    expect(disableMenuItem).toHaveAttribute('aria-disabled', 'true');
    expect(deleteMenuItem).toHaveAttribute('aria-disabled', 'true');

    if (editMenuItem) fireEvent.click(editMenuItem);
    if (disableMenuItem) fireEvent.click(disableMenuItem);
    if (deleteMenuItem) fireEvent.click(deleteMenuItem);

    expect(screen.queryByLabelText('Alert symbol')).not.toBeInTheDocument();
    expect(screen.getByText('Active', { selector: '.rtx-alerts-status' })).toBeInTheDocument();
    expect(createMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('does not register a duplicate 1000ms interval in AlertsTab when an active timed alert exists', async () => {
    const scope = `auth:${getCurrentBrokerAccountSessionScopeKey()}`;
    const targetTimeMs = Date.now() + 60_000;
    const seeded = createLocalTimeAlert(scope, {
      message: 'Canonical timer watch',
      targetTimeMs,
      mt5Meta: {
        ...DEFAULT_ALERT_MT5_METADATA,
        source: 'time',
        targetTimeMs,
      },
    });
    expect(seeded).not.toBeNull();

    fetchMock.mockResolvedValue([]);
    const setIntervalSpy = vi.spyOn(window, 'setInterval');

    try {
      const { unmount } = render(<AlertsTab active />);
      expect(await screen.findByText('Canonical timer watch')).toBeInTheDocument();

      const tabOneSecondIntervals = setIntervalSpy.mock.calls.filter(([, delay]) => delay === 1000);
      expect(tabOneSecondIntervals).toHaveLength(0);

      unmount();
      setIntervalSpy.mockClear();

      function MonitorAndAlertsHarness() {
        useServerPriceAlertMonitor();
        return <AlertsTab active />;
      }

      render(<MonitorAndAlertsHarness />);
      expect(await screen.findByText('Canonical timer watch')).toBeInTheDocument();

      const combinedOneSecondIntervals = setIntervalSpy.mock.calls.filter(([, delay]) => delay === 1000);
      expect(combinedOneSecondIntervals).toHaveLength(1);
    } finally {
      setIntervalSpy.mockRestore();
    }
  });
});
