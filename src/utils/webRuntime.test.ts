// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isDeployedWebTerminal,
  isFramelessElectronDesktopShell,
  isLocalhostWebTerminal,
  isNativeDesktopApp,
  isNativeFramedDesktopHost,
} from './webRuntime';

const originalElectronDescriptor = Object.getOwnPropertyDescriptor(window, 'electron');
const originalRtx5ElectronDescriptor = Object.getOwnPropertyDescriptor(window, 'rtx5Electron');
const originalElectronApiDescriptor = Object.getOwnPropertyDescriptor(window, 'electronAPI');
const originalLocation = window.location;

const setProp = (name: 'electron' | 'rtx5Electron' | 'electronAPI', value: unknown) => {
  Object.defineProperty(window, name, {
    configurable: true,
    writable: true,
    value,
  });
};

const setTestLocation = (url: string) => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: new URL(url),
  });
};

const makeWindowBridge = (extra?: Record<string, unknown>) => ({
  minimize: vi.fn(),
  maximize: vi.fn(),
  close: vi.fn(),
  isMaximized: vi.fn().mockResolvedValue(false),
  setTitle: vi.fn(),
  onMaximizeChange: vi.fn(() => vi.fn()),
  ...extra,
});

afterEach(() => {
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
  if (originalElectronApiDescriptor) {
    Object.defineProperty(window, 'electronAPI', originalElectronApiDescriptor);
  } else {
    Reflect.deleteProperty(window, 'electronAPI');
  }
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
});

describe('webRuntime desktop vs web UI host classification', () => {
  it('uses Web UI without Download Desktop for native-framed desktop .exe with explicit nativeFrame flag', () => {
    setTestLocation('http://127.0.0.1:18403/');
    setProp('rtx5Electron', { isDesktop: true, platform: 'win32' });
    setProp('electronAPI', { isDesktop: true, platform: 'win32' });
    setProp('electron', {
      appVersion: '1.3.13',
      isPackaged: true,
      window: makeWindowBridge({ nativeFrame: true }),
    });

    expect(isNativeFramedDesktopHost()).toBe(true);
    expect(isFramelessElectronDesktopShell()).toBe(false);
    expect(isNativeDesktopApp()).toBe(true);
    expect(isDeployedWebTerminal()).toBe(false);
    expect(isLocalhostWebTerminal()).toBe(false);
  });

  it('uses Web UI without Download Desktop for already-deployed v1.3.12 native desktop .exe over OTA (without nativeFrame flag)', () => {
    setTestLocation('http://127.0.0.1:18403/');
    setProp('rtx5Electron', { isDesktop: true, platform: 'win32' });
    setProp('electronAPI', { isDesktop: true, platform: 'win32' });
    setProp('electron', {
      appVersion: '1.3.12',
      isPackaged: true,
      window: makeWindowBridge(),
    });

    expect(isNativeFramedDesktopHost()).toBe(true);
    expect(isFramelessElectronDesktopShell()).toBe(false);
    expect(isNativeDesktopApp()).toBe(true);
    expect(isDeployedWebTerminal()).toBe(false);
  });

  it('uses Web UI with Download Desktop for deployed web-tcp browser terminal', () => {
    setTestLocation('https://tcp-terminal.orrnn.com/');
    setProp('rtx5Electron', { isDesktop: true, platform: 'web-tcp' });
    setProp('electronAPI', { isDesktop: true, platform: 'web-tcp' });
    setProp('electron', { app: { quit: vi.fn() } });

    expect(isNativeFramedDesktopHost()).toBe(false);
    expect(isFramelessElectronDesktopShell()).toBe(false);
    expect(isNativeDesktopApp()).toBe(false);
    expect(isDeployedWebTerminal()).toBe(true);
    expect(isLocalhostWebTerminal()).toBe(false);
  });

  it('uses Web UI with localhost version slot for standard browser on localhost', () => {
    setTestLocation('http://localhost:5173/');
    Reflect.deleteProperty(window, 'rtx5Electron');
    Reflect.deleteProperty(window, 'electronAPI');
    Reflect.deleteProperty(window, 'electron');

    expect(isNativeFramedDesktopHost()).toBe(false);
    expect(isFramelessElectronDesktopShell()).toBe(false);
    expect(isNativeDesktopApp()).toBe(false);
    expect(isDeployedWebTerminal()).toBe(false);
    expect(isLocalhostWebTerminal()).toBe(true);
  });

  it('keeps frameless Electron shell enabled when only window.electron.window is injected', () => {
    setProp('electron', { window: makeWindowBridge() });
    Reflect.deleteProperty(window, 'rtx5Electron');
    Reflect.deleteProperty(window, 'electronAPI');

    expect(isNativeFramedDesktopHost()).toBe(false);
    expect(isFramelessElectronDesktopShell()).toBe(true);
    expect(isNativeDesktopApp()).toBe(true);
    expect(isDeployedWebTerminal()).toBe(false);
  });
});
