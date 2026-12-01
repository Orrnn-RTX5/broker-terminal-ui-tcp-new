import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Platform brand: the terminal shows ONE RTX5 app icon everywhere the app itself is shown (app fallback,
// titlebar, favicon, desktop build). Broker logos come from broker config only, never from these files.
const root = process.cwd();
const read = (file: string) => readFileSync(path.resolve(root, file));

// Real desktop build assets (the Go build and the installer embed these).
const DESKTOP_APP_ICON = 'desktop-clients/cmd/rtx5-setup-installer/rtx5-app-icon.png';
const DESKTOP_WINDOWS_ICON = 'desktop-clients/assets/rtx5.ico';

describe('platform RTX5 brand assets', () => {
  it('ships only the RTX5 app icon and the chart watermark in public/brand', () => {
    expect(readdirSync(path.resolve(root, 'public/brand'))).toEqual(['rtx5-chart-watermark.png', 'terminal-icon.png']);
  });

  it('uses the same RTX5 app icon for the app fallback, browser favicon, titlebar and desktop build', () => {
    const icon = read(DESKTOP_APP_ICON);
    expect(read('public/brand/terminal-icon.png').equals(icon)).toBe(true);
    expect(read('public/favicon.png').equals(icon)).toBe(true);
    expect(read('public/titlebar-icon.png').equals(icon)).toBe(true);
    expect(read('public/favicon.ico').equals(read(DESKTOP_WINDOWS_ICON))).toBe(true);
    expect(read('index.html').toString()).toContain('href="/favicon.png"');
  });

  it('points the logo fallback at the platform app icon and keeps broker logos out of it', () => {
    const logoSource = read('src/components/BrokerLogoImage.tsx').toString();
    expect(logoSource).toContain("toPublicAssetPath('brand/terminal-icon.png')");
    const placeholderMatch = logoSource.match(/export const isPlaceholderBrokerLogoUrl =[\s\S]*?;\r?\n/);
    expect(placeholderMatch).not.toBeNull();
    expect(placeholderMatch![0]).toMatch(/brand\\\/rtx5-app-icon\\\.png/);
    const logoRest = logoSource.replace(placeholderMatch![0], '');
    expect(logoRest, 'src/components/BrokerLogoImage.tsx').not.toMatch(/rtx5-app-icon|rtx5-login-wordmark/);
    for (const file of ['index.html', 'src/components/WelcomeTerminal.tsx']) {
      expect(read(file).toString(), file).not.toMatch(/rtx5-app-icon|rtx5-login-wordmark/);
    }
  });

  it('never shows the RTX5 icon in a broker slot: a broker with no logo gets the letter fallback', () => {
    const logoSource = read('src/components/BrokerLogoImage.tsx').toString();
    // Default: a passed broker falls back to '' (letter/initial), no broker falls back to the RTX5 app icon.
    expect(logoSource).toContain("const effectiveFallbackUrl = appFallbackUrl ?? (broker ? '' : APP_FALLBACK_LOGO_SRC);");

    const statusBar = read('src/components/layout/StatusBar.tsx').toString();
    const menuBar = read('src/components/layout/MenuBar.tsx').toString();
    expect(statusBar).not.toMatch(/favicon\.png|rtx5-chart-watermark/);
    expect(menuBar).not.toMatch(/rtx5-chart-watermark/);
    expect(statusBar).toMatch(/appFallbackUrl=\{[^}]*\? '' : APP_FALLBACK_LOGO_SRC\}/);
    expect(menuBar).toMatch(/appFallbackUrl=\{[^}]*\? '' : APP_FALLBACK_LOGO_SRC\}/);
    expect(statusBar).toContain('fallback={(');
    expect(menuBar).toContain('fallback={(');

    // The titlebar is the one platform surface that passes the RTX5 icon explicitly.
    const shell = read('src/components/layout/DesktopWindowShell.tsx').toString();
    expect(shell).toContain("const DEFAULT_TITLEBAR_ICON = './titlebar-icon.png';");
    expect(shell).toContain('src={DEFAULT_TITLEBAR_ICON}');
  });
});
