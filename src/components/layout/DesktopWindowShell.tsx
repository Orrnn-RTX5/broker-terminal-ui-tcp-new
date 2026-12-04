import { useUiTranslation } from '../../hooks/useUiTranslation';
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { BROKER_CHROME_EVENT, getBrokerChrome, type BrokerChromeState } from '../../services/brokerPresentation';
import { getRuntimeBrokerConfiguration } from '../../config/backendTarget.js';
import { toLocalDevProxyUrl } from '../../config/api';
import './DesktopWindowShell.css';
import { BrokerLogoImage, isPlaceholderBrokerLogoUrl, normalizeSameOriginHttpsUrl } from '../BrokerLogoImage';
import { isFramelessElectronDesktopShell } from '../../utils/webRuntime';

interface DesktopWindowShellProps {
  children: ReactNode;
}

type ElectronWindowApi = NonNullable<Window['electron']>['window'];

const DEFAULT_DESKTOP_TITLE = 'RTX5 Terminal 64-Bit';
const DEFAULT_TITLEBAR_ICON = './titlebar-icon.png';

const readDesktopTitle = (): string => {
  const title = typeof document === 'undefined' ? '' : document.title.trim();
  return !title || /Web\s*Terminal/i.test(title) ? DEFAULT_DESKTOP_TITLE : title;
};

function DesktopTitleClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <time className="rtx-desktop-titlebar__clock" dateTime={now.toISOString()} title="UTC">{now.toISOString().slice(11, 19)} UTC</time>;
}

function ElectronDesktopWindowShell({
  children,
  electronWindow,
}: DesktopWindowShellProps & { electronWindow: ElectronWindowApi }) {
  const tr = useUiTranslation();
  const [isMaximized, setIsMaximized] = useState(false);
  const [title, setTitle] = useState(readDesktopTitle);
  const [brokerChrome, setBrokerChrome] = useState(getBrokerChrome);

  useLayoutEffect(() => {
    document.documentElement.classList.add('rtx-desktop-shell-active');
    return () => document.documentElement.classList.remove('rtx-desktop-shell-active');
  }, []);

  useEffect(() => {
    let active = true;

    electronWindow.isMaximized()
      .then((maximized) => {
        if (active) setIsMaximized(maximized);
      })
      .catch(() => {
        if (active) setIsMaximized(false);
      });

    const unsubscribe = electronWindow.onMaximizeChange((maximized) => {
      if (active) setIsMaximized(maximized);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [electronWindow]);

  useEffect(() => {
    const refreshTitle = () => setTitle(readDesktopTitle());

    const observer = new MutationObserver(refreshTitle);
    const titleElement = document.querySelector('title');
    if (titleElement) {
      observer.observe(titleElement, { childList: true, characterData: true, subtree: true });
    } else {
      observer.observe(document.head, { childList: true, subtree: true });
    }

    const onBrokerChrome = (event: Event) => {
      const detail = (event as CustomEvent<BrokerChromeState>).detail;
      setBrokerChrome(detail || getBrokerChrome());
      refreshTitle();
    };
    window.addEventListener(BROKER_CHROME_EVENT, onBrokerChrome);

    return () => {
      observer.disconnect();
      window.removeEventListener(BROKER_CHROME_EVENT, onBrokerChrome);
    };
  }, []);

  const storedBrokerId = typeof window !== 'undefined'
    ? String(
      window.localStorage.getItem('broker_id')
      || window.localStorage.getItem('rtx_broker_id')
      || getRuntimeBrokerConfiguration().brokerId
      || '',
    ).trim()
    : '';
  const effectiveBrokerId = String(brokerChrome.brokerId || storedBrokerId || '').trim();
  const rawStoredLogo = typeof window !== 'undefined' ? String(window.localStorage.getItem('logo_url') || '').trim() : '';
  const validStoredLogo = isPlaceholderBrokerLogoUrl(rawStoredLogo) ? '' : rawStoredLogo;
  const rawChromeLogo = isPlaceholderBrokerLogoUrl(brokerChrome.logoUrl) ? '' : String(brokerChrome.logoUrl || '').trim();
  const effectiveLogoUrl = toLocalDevProxyUrl(normalizeSameOriginHttpsUrl(rawChromeLogo || validStoredLogo));
  const effectiveServerUrl = typeof window !== 'undefined'
    ? String(window.localStorage.getItem('server_url') || window.localStorage.getItem('backend_url') || '').trim()
    : '';

  return (
    <div className="rtx-desktop-shell" data-rtx-desktop-shell="true">
      <header className="rtx-desktop-titlebar" aria-label={tr("Application title bar")}>
        <div className="rtx-desktop-titlebar__drag-region">
          <BrokerLogoImage
            className="rtx-desktop-titlebar__icon"
            broker={effectiveBrokerId || effectiveLogoUrl ? {
              broker_id: effectiveBrokerId,
              broker_name: brokerChrome.brokerName,
              logo_url: effectiveLogoUrl,
              server_url: effectiveServerUrl,
            } : null}
            appFallbackUrl={DEFAULT_TITLEBAR_ICON}
            alt=""
          />
          <DesktopTitleClock />
          <span className="rtx-desktop-titlebar__title" title={tr(title)}>{tr(title)}</span>
        </div>

        <div
          className="rtx-desktop-titlebar__controls"
          data-window-controls
          role="toolbar"
          aria-label={tr("Window controls")}
        >
          <button
            type="button"
            className="rtx-desktop-titlebar__control"
            aria-label={tr("Minimize window")}
            title={tr("Minimize")}
            onClick={() => electronWindow.minimize()}
          >
            <Minus size={13} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="rtx-desktop-titlebar__control"
            aria-label={isMaximized ? tr("Restore window") : tr("Maximize window")}
            title={isMaximized ? tr("Restore") : tr("Maximize")}
            onClick={() => electronWindow.maximize()}
          >
            {isMaximized ? (
              <Copy size={12} strokeWidth={1.45} aria-hidden="true" />
            ) : (
              <Square size={11} strokeWidth={1.45} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="rtx-desktop-titlebar__control rtx-desktop-titlebar__control--close"
            aria-label={tr("Close window")}
            title={tr("Close")}
            onClick={() => electronWindow.close()}
          >
            <X size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </header>

      <main className="rtx-desktop-shell__content">{children}</main>
    </div>
  );
}

export function DesktopWindowShell({ children }: DesktopWindowShellProps) {
  const electronWindow = isFramelessElectronDesktopShell() ? window.electron?.window : undefined;
  if (!electronWindow) return <>{children}</>;

  return (
    <ElectronDesktopWindowShell electronWindow={electronWindow}>
      {children}
    </ElectronDesktopWindowShell>
  );
}

