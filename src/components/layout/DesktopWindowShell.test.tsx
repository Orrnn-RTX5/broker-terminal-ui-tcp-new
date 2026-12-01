// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyBrokerChrome, applyTerminalWindowTitle } from '../../services/brokerPresentation';
import { DesktopWindowShell } from './DesktopWindowShell';

type ElectronWindowApi = NonNullable<Window['electron']>['window'];

const installElectronBridge = () => {
  let maximizeListener: ((maximized: boolean) => void) | undefined;
  const unsubscribe = vi.fn();
  const windowApi: ElectronWindowApi = {
    minimize: vi.fn(),
    maximize: vi.fn(),
    close: vi.fn(),
    isMaximized: vi.fn().mockResolvedValue(false),
    setTitle: vi.fn(),
    onMaximizeChange: vi.fn((listener) => {
      maximizeListener = listener;
      return unsubscribe;
    }),
  };

  Object.defineProperty(window, 'electron', {
    configurable: true,
    writable: true,
    value: { window: windowApi },
  });

  return {
    windowApi,
    unsubscribe,
    emitMaximizeChange: (maximized: boolean) => maximizeListener?.(maximized),
  };
};

describe('DesktopWindowShell', () => {
  beforeEach(() => {
    document.title = 'RTX5 Terminal 64-Bit';
    delete window.electron;
  });

  afterEach(() => {
    cleanup();
    applyBrokerChrome({});
    delete window.electron;
    document.documentElement.classList.remove('rtx-desktop-shell-active');
  });

  it('leaves the browser render tree unchanged when the Electron window bridge is absent', () => {
    const view = render(
      <DesktopWindowShell>
        <div data-testid="content">Browser content</div>
      </DesktopWindowShell>,
    );

    expect(view.container.querySelector('[data-rtx-desktop-shell="true"]')).toBeNull();
    expect(document.documentElement.classList.contains('rtx-desktop-shell-active')).toBe(false);
    expect(view.container.children).toHaveLength(1);
    expect(view.container.firstElementChild).toBe(view.getByTestId('content'));
  });

  it('moves the ticking UTC clock to the title bar and clears its timer on unmount', async () => {
    installElectronBridge();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-11T07:19:35Z'));
    try {
      const view = render(<DesktopWindowShell><div>Content</div></DesktopWindowShell>);
      await act(async () => {});
      expect(view.getByText('07:19:35 UTC')).toBeTruthy();
      act(() => vi.advanceTimersByTime(1000));
      expect(view.getByText('07:19:36 UTC')).toBeTruthy();
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders compact desktop chrome and delegates all window actions to the preload bridge', async () => {
    const bridge = installElectronBridge();
    const view = render(
      <DesktopWindowShell>
        <div data-testid="content">Desktop content</div>
      </DesktopWindowShell>,
    );

    const shell = view.container.querySelector('[data-rtx-desktop-shell="true"]');
    expect(shell).not.toBeNull();
    expect(document.documentElement.classList.contains('rtx-desktop-shell-active')).toBe(true);
    // Platform surface: with no broker title the window shows the RTX5 product brand, not a neutral label.
    expect(view.getByText('RTX5 Terminal 64-Bit')).toBeTruthy();
    expect(view.container.querySelector('[data-rtx-desktop-shell="true"]')?.textContent).not.toMatch(/Web Terminal/);
    // No broker is hardcoded: before login the shell shows no broker name or vendor domain.
    expect(view.container.querySelector('[data-rtx-desktop-shell="true"]')?.textContent).not.toMatch(/FXTrust|AnimeshFX|IC Markets|Nexa|Achiever|orrnn/i);

    fireEvent.click(view.getByRole('button', { name: 'Minimize window' }));
    fireEvent.click(view.getByRole('button', { name: 'Maximize window' }));
    fireEvent.click(view.getByRole('button', { name: 'Close window' }));

    expect(bridge.windowApi.minimize).toHaveBeenCalledTimes(1);
    expect(bridge.windowApi.maximize).toHaveBeenCalledTimes(1);
    expect(bridge.windowApi.close).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(bridge.windowApi.isMaximized).toHaveBeenCalledTimes(1));

    act(() => bridge.emitMaximizeChange(true));
    expect(view.getByRole('button', { name: 'Restore window' })).toBeTruthy();

    view.unmount();
    expect(bridge.unsubscribe).toHaveBeenCalledTimes(1);
    expect(document.documentElement.classList.contains('rtx-desktop-shell-active')).toBe(false);
  });

  it('tracks the authenticated terminal title without importing authenticated state', async () => {
    installElectronBridge();
    const view = render(
      <DesktopWindowShell>
        <div>Desktop content</div>
      </DesktopWindowShell>,
    );

    act(() => {
      applyTerminalWindowTitle({ brokerId: 'fixture-routing', brokerName: 'Fixture Markets' });
    });

    await waitFor(() => {
      expect(view.getByText('RTX5 Terminal 64-Bit - Fixture Markets')).toBeTruthy();
    });
  });

  it('keeps the RTX5 titlebar icon when a broker is selected', async () => {
    installElectronBridge();
    const view = render(
      <DesktopWindowShell>
        <div>Desktop content</div>
      </DesktopWindowShell>,
    );

    act(() => {
      applyBrokerChrome({
        brokerId: 'nexa-routing',
        brokerName: 'Nexa',
        logoUrl: 'https://directory.example.test/nexa.ico',
        updateLoginTitle: true,
      });
    });

    await waitFor(() => {
      expect(view.getByText('RTX5 Terminal 64-Bit')).toBeTruthy();
      expect(view.container.querySelector('.rtx-desktop-titlebar__icon')).toHaveAttribute(
        'src',
        './titlebar-icon.png',
      );
    });
  });
});
