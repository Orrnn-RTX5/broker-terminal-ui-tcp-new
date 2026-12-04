const LOCALHOST_HOSTNAME_RE = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?)$|\.localhost$/i;

type RuntimeWindowLike = Window & {
  rtx5Electron?: { isDesktop?: unknown; platform?: unknown };
  electronAPI?: { isDesktop?: unknown; platform?: unknown };
};

const isWebTcpPlatform = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().toLowerCase() === 'web-tcp';

/**
 * True when running inside the native-framed desktop host (`clientcore` Win32
 * WebView2 / macOS WKWebView / Linux WebKitGTK), which owns an OS title bar
 * and renders the unified Web UI (without "Download Desktop") while keeping
 * native capabilities (`setTitle`, `openDataFolder`, `openExternal`, `updater`,
 * `startupReady`) active on `window.electron`.
 */
export function isNativeFramedDesktopHost(): boolean {
  if (typeof window === 'undefined') return false;
  const runtimeWindow = window as RuntimeWindowLike;
  if (runtimeWindow.electron?.window?.nativeFrame === true) {
    return true;
  }
  if (isWebTcpPlatform(runtimeWindow.rtx5Electron?.platform) || isWebTcpPlatform(runtimeWindow.electronAPI?.platform)) {
    return false;
  }
  return Boolean(
    (runtimeWindow.rtx5Electron && (runtimeWindow.rtx5Electron.isDesktop === true || typeof runtimeWindow.rtx5Electron.platform === 'string'))
    || (runtimeWindow.electronAPI && (runtimeWindow.electronAPI.isDesktop === true || typeof runtimeWindow.electronAPI.platform === 'string'))
  );
}

/**
 * True ONLY for a legacy frameless Electron window that relies on the in-app
 * custom title bar (`DesktopWindowShell`) and desktop-shell layout overrides.
 * Native-framed desktop apps (`RTX5-Terminal64.exe`, macOS, Linux) return false
 * so they render the exact Web UI (vertical left drawing tools rail, single-row
 * web top toolbar, rail menu, web dialogs) while hiding "Download Desktop" via
 * `isNativeDesktopApp()`.
 */
export function isFramelessElectronDesktopShell(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.electron?.window) && !isNativeFramedDesktopHost();
}

/**
 * True when running inside the native desktop shell (`clientcore` WebView/WKWebView/WebKitGTK
 * or packaged Electron). Always false for the browser `web-tcp` bridge and standard web browsers.
 */
export function isNativeDesktopApp(): boolean {
  if (typeof window === 'undefined') return false;
  const runtimeWindow = window as RuntimeWindowLike;
  if (isWebTcpPlatform(runtimeWindow.rtx5Electron?.platform) || isWebTcpPlatform(runtimeWindow.electronAPI?.platform)) {
    return false;
  }
  return Boolean(
    runtimeWindow.rtx5Electron
    || runtimeWindow.electronAPI
    || runtimeWindow.electron
    || window.location?.protocol === 'file:'
    || (typeof navigator !== 'undefined' && navigator.userAgent.includes('Electron'))
  );
}

/** True when the current browser page is served from a local loopback host. */
export function isLocalhostHostname(hostname?: string): boolean {
  const host = hostname ?? (typeof window !== 'undefined' ? window.location?.hostname || '' : '');
  return LOCALHOST_HOSTNAME_RE.test(host.trim());
}

/** True when running in a browser on localhost (excludes the installed desktop app, which uses 127.0.0.1 internally). */
export function isLocalhostWebTerminal(): boolean {
  return typeof window !== 'undefined' && !isNativeDesktopApp() && isLocalhostHostname();
}

/** True when running in a browser on a deployed (non-localhost) host. */
export function isDeployedWebTerminal(): boolean {
  return typeof window !== 'undefined' && !isNativeDesktopApp() && !isLocalhostHostname();
}
