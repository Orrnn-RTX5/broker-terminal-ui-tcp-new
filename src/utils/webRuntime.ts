const LOCALHOST_HOSTNAME_RE = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?)$|\.localhost$/i;

type RuntimeWindowLike = Window & {
  rtx5Electron?: { platform?: unknown };
  electronAPI?: { platform?: unknown };
};

const isWebTcpPlatform = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().toLowerCase() === 'web-tcp';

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
