// Must stay the first import: it takes the web-terminal SSO handoff before any other module runs.
import './startup/webTerminalSsoEarly';
import './startup/webTcpRoutingReconcileEarly';
import { mountApp } from './bootstrap';
import { mountRtx5VersionBadge } from './components/mountRtx5VersionBadge';
import { reconcileFreshAppLaunch } from './services/sessionViewState';
import { installBrowserContextMenuGuard } from './utils/browserContextMenuGuard';
import { isLocalhostWebTerminal } from './utils/webRuntime';

// ── Electron-only: Suppress all console output and runtime errors ──
// In Electron, end users must never see red error overlays or console noise.
// In browser/dev mode everything works normally so devs still see all output.
(function suppressInElectron() {
  type ElectronWindow = Window & {
    electronAPI?: unknown;
    __originalConsole?: Console;
  };
  const electronWindow = window as ElectronWindow;
  const isElectron = !!(
    electronWindow.electron ||
    electronWindow.electronAPI ||
    navigator.userAgent.includes('Electron') ||
    window.location.protocol === 'file:'
  );
  if (!isElectron) return; // Browser/dev — leave console untouched

  // Silence all console methods
  const noop = () => { };
  electronWindow.__originalConsole = { ...console };
  const mutableConsole = console as unknown as Record<
    'log' | 'info' | 'warn' | 'error' | 'debug' | 'trace' | 'group' | 'groupCollapsed' | 'groupEnd',
    () => void
  >;
  mutableConsole.log = noop;
  mutableConsole.info = noop;
  mutableConsole.warn = noop;
  mutableConsole.error = noop;
  mutableConsole.debug = noop;
  mutableConsole.trace = noop;
  mutableConsole.group = noop;
  mutableConsole.groupCollapsed = noop;
  mutableConsole.groupEnd = noop;

  // Swallow all uncaught JS errors silently
  window.onerror = () => true;

  // Swallow all unhandled promise rejections silently
  window.addEventListener('unhandledrejection', (e) => {
    e.preventDefault();
  });

  // Prevent Vite/React error overlay from appearing
  window.addEventListener('error', (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
})();

// ── One-time migration: strip stale `isAuthenticated` from Zustand persist ──
// Previously this field was included in the persisted state, which caused charts
// to appear after a refresh even without a fresh login. This cleans it up once.
try {
  const stored = localStorage.getItem('trading-app-storage');
  if (stored) {
    const parsed = JSON.parse(stored);
    if (parsed?.state && 'isAuthenticated' in parsed.state) {
      delete parsed.state.isAuthenticated;
      localStorage.setItem('trading-app-storage', JSON.stringify(parsed));
    }
  }
} catch { /* ignore parse errors */ }

// ── One-time migration: clear stale pre-fix fallback symbol selection ──
// Earlier builds without a configured default symbol wrote the first alphabetical
// catalog symbol into `rtx5_selected_symbol` during startup reconciliation. Clear
// that stale automatic fallback once so the configured default symbol opens first,
// while preserving all subsequent user symbol changes across reloads and restarts.
try {
  if (!localStorage.getItem('rtx5_selected_symbol_v2_migrated')) {
    localStorage.removeItem('rtx5_selected_symbol');
    localStorage.setItem('rtx5_selected_symbol_v2_migrated', '1');
  }
  if (!localStorage.getItem('rtx5_selected_symbol_v3_migrated')) {
    localStorage.removeItem('rtx5_selected_symbol');
    localStorage.setItem('rtx5_selected_symbol_v3_migrated', '1');
  }
  if (!localStorage.getItem('rtx5_mw_grid_v3_migrated')) {
    const rawMwOptions = localStorage.getItem('rtx5_marketwatch_options');
    if (rawMwOptions) {
      const parsedMwOptions = JSON.parse(rawMwOptions);
      if (parsedMwOptions && typeof parsedMwOptions === 'object') {
        parsedMwOptions.showGrid = true;
        localStorage.setItem('rtx5_marketwatch_options', JSON.stringify(parsedMwOptions));
      }
    }
    localStorage.setItem('rtx5_mw_grid_v3_migrated', '1');
  }
  if (!localStorage.getItem('rtx5-main-light-restored-v4')) {
    const rawThemeAppearance = localStorage.getItem('rtx5-theme-appearance');
    if (rawThemeAppearance) {
      const parsedTheme = JSON.parse(rawThemeAppearance);
      if (parsedTheme && typeof parsedTheme === 'object') {
        parsedTheme.contrast = 'default';
        parsedTheme.light = {
          preset: 'default-light',
          background: '#F9F9F9',
          foreground: '#101010',
          accent: '#007ACC',
        };
        localStorage.setItem('rtx5-theme-appearance', JSON.stringify(parsedTheme));
      }
    }
    localStorage.setItem('rtx5-main-light-restored-v4', '1');
  }
} catch { /* ignore storage errors */ }

// Keep bootstrap statically discoverable from the first entry request.
// Desktop builds include login here; web builds defer its code and styles
// while their public terminal runtime loads through AppShell.
installBrowserContextMenuGuard();
reconcileFreshAppLaunch();

try {
  mountApp();
} catch (error) {
  console.error('Application bootstrap failed:', error);
  throw error;
}

// Retire workers from older releases. This is intentionally asynchronous and
// never reloads the page; it fixes subsequent launches without creating a
// second navigation or competing with the current render.
if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.getRegistrations()
    .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister())))
    .catch(() => undefined);
}

// Show UI + Backend build versions on local browser dev only (hidden on deployed web & desktop apps).
if (isLocalhostWebTerminal()) {
  mountRtx5VersionBadge('/api/v2/version');
}
