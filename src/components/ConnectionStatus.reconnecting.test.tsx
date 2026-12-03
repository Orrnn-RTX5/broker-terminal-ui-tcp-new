import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionStatus } from './ConnectionStatus';
import { useWebSocketStore } from '../store/useWebSocketStore';

vi.mock('./LoginDialog', () => ({ LoginDialog: () => null }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useWebSocketStore.setState({ connectionState: 'disconnected', fixConnectionState: 'disconnected', legacyConnectionState: 'disconnected', isStale: false });
});

describe('status bar while the server is unreachable', () => {
  it('shows "Reconnecting to server…" while the socket reconnects with backoff', () => {
    useWebSocketStore.setState({
      connectionState: 'reconnecting', fixConnectionState: 'reconnecting', legacyConnectionState: 'disconnected', isStale: false,
    });
    render(<ConnectionStatus />);
    expect(screen.getByText('Reconnecting to server…')).toBeInTheDocument();
  });

  it('returns to "Connected" when the socket recovers', () => {
    useWebSocketStore.setState({
      connectionState: 'connected', fixConnectionState: 'connected', legacyConnectionState: 'disconnected', isStale: false,
    });
    render(<ConnectionStatus />);
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.queryByText('Reconnecting to server…')).not.toBeInTheDocument();
  });

  it('flips immediately from "Connected" to "Offline" on browser offline event and recovers on online (T2696)', () => {
    useWebSocketStore.setState({
      connectionState: 'connected',
      fixConnectionState: 'connected',
      legacyConnectionState: 'connected',
      isStale: false,
      fixMetrics: { ...useWebSocketStore.getState().fixMetrics, lastLatency: 0.2, latencyMeasuredAt: Date.now() },
    });
    render(<ConnectionStatus />);
    expect(screen.getByText('Connected 0.2ms')).toBeInTheDocument();

    act(() => {
      vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
      useWebSocketStore.getState().setConnectionState('offline', 'fix_socket');
    });
    expect(useWebSocketStore.getState().connectionState).toBe('offline');
    expect(screen.getByText('Offline')).toBeInTheDocument();
    expect(screen.queryByText(/Connected/)).not.toBeInTheDocument();

    act(() => {
      vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
      useWebSocketStore.getState().setConnectionState('connected', 'fix_socket');
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByText('Connected 0.2ms')).toBeInTheDocument();
  });
});
