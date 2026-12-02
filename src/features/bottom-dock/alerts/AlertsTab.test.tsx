// @vitest-environment jsdom
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitBrokerAccountSessionScope } from '../../../services/brokerSession';
import { useAppStore } from '../../../store/useAppStore';

const { fetchMock, createMock, deleteMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  createMock: vi.fn(),
  deleteMock: vi.fn(),
}));

vi.mock('../../../services/alertsService', async () => {
  const actual = await vi.importActual<typeof import('../../../services/alertsService')>('../../../services/alertsService');
  return {
    ...actual,
    fetchPriceAlerts: fetchMock,
    createPriceAlert: createMock,
    deletePriceAlert: deleteMock,
  };
});

import { AlertsTab } from './AlertsTab';

describe('AlertsTab', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    createMock.mockReset();
    deleteMock.mockReset();
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '9001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.test',
    });
    useAppStore.setState({ isAuthenticated: true, selectedSymbol: 'EURUSD', ticks: {} });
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
});
