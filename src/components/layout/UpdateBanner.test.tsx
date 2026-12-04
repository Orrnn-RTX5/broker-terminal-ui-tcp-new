// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateActionResult, UpdateStatusPayload } from '../../types/trading';
import { formatUpdateVersion } from '../../hooks/useDesktopUpdater';
import { StatusBar } from './StatusBar';
import { UpdateBanner } from './UpdateBanner';

vi.mock('../../hooks/useUiTranslation', () => ({
  useUiTranslation: () => (value: string) => value,
}));
vi.mock('../../hooks/useTerminalTitle', () => ({
  WEB_TERMINAL_TITLE: 'Web Terminal',
  getWebTerminalTitle: () => 'Web Terminal',
  isSameTerminalLabel: () => false,
  useTerminalBrokerInfo: () => ({
    accountId: '100043',
    accountName: 'Trader',
    serverName: 'Orrnn',
    brokerName: 'Orrnn',
    marginMode: 'Hedge',
    logoUrl: '',
    logoBaseCandidates: [],
  }),
  getLogoUrl: (url: string) => url,
}));
vi.mock('../../store/useWebSocketStore', () => ({
  useWebSocketStore: (selector: (state: unknown) => unknown) => selector({
    connectionState: 'connected',
    isStale: false,
    legacyMetrics: { lastLatency: 42 },
  }),
}));
vi.mock('../../store/useAppStore', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector({
    wsConnected: true,
    tradeApiStatus: { loading: false, error: null },
  }),
}));
vi.mock('../ui/Icon', () => ({ Icon: () => null }));
vi.mock('../LoginDialog', () => ({ LoginDialog: () => null }));

const originalElectronDescriptor = Object.getOwnPropertyDescriptor(window, 'electron');
const originalRtx5ElectronDescriptor = Object.getOwnPropertyDescriptor(window, 'rtx5Electron');

function installUpdaterBridge(appVersion = '1.3.13') {
  const listeners = new Set<(payload: UpdateStatusPayload) => void>();
  const emit = (payload: UpdateStatusPayload) => {
    listeners.forEach((cb) => cb(payload));
  };

  let checkHandler: () => Promise<UpdateActionResult> = async () => {
    emit({ status: 'checking', percent: 0, message: 'Checking for updates...' });
    emit({ status: 'not-available', percent: 100, message: 'Up to date', version: appVersion });
    return { ok: true, version: appVersion };
  };

  const checkForUpdates = vi.fn(() => checkHandler());
  const downloadNow = vi.fn(async (): Promise<UpdateActionResult> => ({ ok: true, version: '1.3.14' }));
  const installNow = vi.fn();

  Object.defineProperty(window, 'rtx5Electron', {
    configurable: true,
    writable: true,
    value: { isDesktop: true, platform: 'win32' },
  });
  Object.defineProperty(window, 'electron', {
    configurable: true,
    writable: true,
    value: {
      appVersion,
      isPackaged: true,
      updater: {
        isSupported: true,
        onStatus: (cb: (payload: UpdateStatusPayload) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        checkForUpdates,
        downloadNow,
        installNow,
      },
    },
  });

  return {
    emit,
    setCheckHandler: (fn: () => Promise<UpdateActionResult>) => {
      checkHandler = fn;
    },
    checkForUpdates,
    downloadNow,
    installNow,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (originalElectronDescriptor) {
    Object.defineProperty(window, 'electron', originalElectronDescriptor);
  } else {
    Reflect.deleteProperty(window, 'electron');
  }
  if (originalRtx5ElectronDescriptor) {
    Object.defineProperty(window, 'rtx5Electron', originalRtx5ElectronDescriptor);
  } else {
    Reflect.deleteProperty(window, 'rtx5Electron');
  }
});

describe('Footer Check updates flow (StatusBar + UpdateBanner)', () => {
  it('normalizes version strings without duplicating the v prefix', () => {
    expect(formatUpdateVersion('1.3.14')).toBe('v1.3.14');
    expect(formatUpdateVersion('v1.3.14')).toBe('v1.3.14');
    expect(formatUpdateVersion('V1.3.14')).toBe('v1.3.14');
    expect(formatUpdateVersion('')).toBe('');
    expect(formatUpdateVersion(null)).toBe('');
  });

  it('shows "Your application is up to date" with version when no update is available and auto-resets', async () => {
    const bridge = installUpdaterBridge('1.3.13');
    render(
      <>
        <StatusBar wsRef={{ current: null }} />
        <UpdateBanner />
      </>,
    );

    const button = screen.getByRole('button', { name: 'Check updates' });
    await act(async () => {
      fireEvent.click(button);
    });

    expect(bridge.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Up to date' })).toHaveAttribute(
      'title',
      'Your application is up to date (v1.3.13)',
    );
    const statusBanner = screen.getByRole('status');
    expect(statusBanner).toHaveTextContent('Your application is up to date');
    expect(statusBanner).toHaveTextContent('v1.3.13');
    expect(statusBanner).not.toHaveTextContent('vv1.3.13');
    expect(statusBanner.querySelector('.rounded-full')).toBeNull();
    expect(statusBanner.className).toContain('w-fit');

    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Check updates' })).toBeInTheDocument();
  });

  it('shows update available with version in both footer and banner when an update is available', async () => {
    const bridge = installUpdaterBridge('1.3.13');
    bridge.setCheckHandler(async () => {
      bridge.emit({ status: 'checking', percent: 0, message: 'Checking for updates...' });
      bridge.emit({ status: 'available', percent: 0, message: 'Update available', version: '1.3.14' });
      return { ok: true, version: '1.3.14' };
    });

    render(
      <>
        <StatusBar wsRef={{ current: null }} />
        <UpdateBanner />
      </>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check updates' }));
    });

    expect(screen.getByRole('button', { name: 'Update available (v1.3.14)' })).toBeInTheDocument();
    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('Update available');
    expect(banner).toHaveTextContent('v1.3.14');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download update' }));
    });
    expect(bridge.downloadNow).toHaveBeenCalledTimes(1);
  });

  it('shows update ready with normalized version when OTA update is downloaded and installs on click', async () => {
    const bridge = installUpdaterBridge('1.3.13');
    bridge.setCheckHandler(async () => {
      bridge.emit({ status: 'checking', percent: 0, message: 'Checking for updates...' });
      bridge.emit({ status: 'downloaded', percent: 100, message: 'Update ready', version: 'v1.3.14' });
      return { ok: true, version: 'v1.3.14' };
    });

    render(
      <>
        <StatusBar wsRef={{ current: null }} />
        <UpdateBanner />
      </>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check updates' }));
    });

    const footerButton = screen.getByRole('button', { name: 'Update ready (v1.3.14)' });
    expect(footerButton).toBeInTheDocument();
    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('Update ready');
    expect(banner).toHaveTextContent('v1.3.14');
    expect(banner).not.toHaveTextContent('vv1.3.14');

    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    expect(bridge.installNow).toHaveBeenCalledTimes(1);
  });

  it('shows an error alert and Retry update button when checking fails', async () => {
    const bridge = installUpdaterBridge('1.3.13');
    bridge.setCheckHandler(async () => {
      bridge.emit({ status: 'checking', percent: 0, message: 'Checking for updates...' });
      bridge.emit({ status: 'error', percent: 0, message: 'SuperAdmin unreachable' });
      return { ok: false, error: 'SuperAdmin unreachable' };
    });

    render(
      <>
        <StatusBar wsRef={{ current: null }} />
        <UpdateBanner />
      </>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check updates' }));
    });

    expect(screen.getByRole('button', { name: 'Retry update' })).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Update failed');
    expect(alert).toHaveTextContent('SuperAdmin unreachable');
  });

  it('does not show an unsolicited up-to-date banner on silent background not-available events', () => {
    const bridge = installUpdaterBridge('1.3.13');
    render(<UpdateBanner />);

    act(() => {
      bridge.emit({ status: 'not-available', percent: 100, message: 'Up to date', version: '1.3.13' });
    });

    expect(screen.queryByRole('status')).toBeNull();
  });
});
