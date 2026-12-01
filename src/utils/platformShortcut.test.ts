import { describe, expect, it } from 'vitest';
import {
  formatLocalizedShortcutHint,
  formatShortcutDefinition,
  formatShortcutDisplayKey,
  formatShortcutInTooltip,
  formatShortcutParts,
  formatShortcutString,
  getSearchableShortcutAliases,
  getShortcutPlatform,
  isMacPlatform,
  usesMacCommandForCtrl,
} from './platformShortcut';

describe('platformShortcut detection across devices', () => {
  it('detects Windows, Linux, Android, ChromeOS, and empty/jsdom runtimes as non-Mac', () => {
    expect(isMacPlatform(undefined)).toBe(false);
    expect(isMacPlatform({ userAgentData: { platform: 'Windows' }, platform: 'Win32' })).toBe(false);
    expect(isMacPlatform({ userAgentData: { platform: 'Linux' }, platform: 'Linux x86_64' })).toBe(false);
    expect(isMacPlatform({ userAgentData: { platform: 'Android' }, platform: 'Linux armv8l' })).toBe(false);
    expect(isMacPlatform({ userAgentData: { platform: 'Chrome OS' }, userAgent: 'Mozilla/5.0 (X11; CrOS x86_64)' })).toBe(false);
    expect(isMacPlatform({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).toBe(false);
    // jsdom on macOS sets platform="" and userAgent="(darwin)"; stays deterministic non-Mac.
    expect(isMacPlatform({ platform: '', userAgent: 'Mozilla/5.0 (darwin) AppleWebKit/537.36 jsdom/31.0.1' })).toBe(false);
    expect(getShortcutPlatform({ platform: 'Win32' })).toBe('windows');
  });

  it('detects macOS browsers, WKWebView, iPadOS, and iOS devices as Mac', () => {
    expect(isMacPlatform({ userAgentData: { platform: 'macOS' }, platform: 'MacIntel' })).toBe(true);
    expect(isMacPlatform({ userAgentData: { platform: 'iOS' } })).toBe(true);
    expect(isMacPlatform({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })).toBe(true);
    expect(isMacPlatform({ platform: 'MacARM64' })).toBe(true);
    expect(isMacPlatform({ platform: 'iPad' })).toBe(true);
    expect(isMacPlatform({ platform: 'iPhone' })).toBe(true);
    expect(isMacPlatform({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15' })).toBe(true);
    expect(getShortcutPlatform({ platform: 'MacIntel' })).toBe('mac');
  });

  it('prioritizes userAgentData.platform over legacy navigator.platform', () => {
    expect(isMacPlatform({ userAgentData: { platform: 'Windows' }, platform: 'MacIntel' })).toBe(false);
    expect(isMacPlatform({ userAgentData: { platform: 'macOS' }, platform: 'Win32' })).toBe(true);
  });
});

describe('platformShortcut modifier mapping and formatting', () => {
  it('maps safe Ctrl combos to Command on Mac while preserving Control for OS-reserved keys', () => {
    expect(usesMacCommandForCtrl({ key: 's', ctrl: true })).toBe(true);
    expect(usesMacCommandForCtrl({ key: 'p', ctrl: true })).toBe(true);
    expect(usesMacCommandForCtrl({ key: 'p', ctrl: true, shift: true })).toBe(true);
    expect(usesMacCommandForCtrl({ key: 'z', ctrl: true })).toBe(true);
    expect(usesMacCommandForCtrl({ key: 'n', ctrl: true, alt: true })).toBe(true);

    expect(usesMacCommandForCtrl({ key: 'm', ctrl: true })).toBe(false);
    expect(usesMacCommandForCtrl({ key: 'F5', ctrl: true })).toBe(false);
    expect(usesMacCommandForCtrl({ key: 'n', ctrl: true })).toBe(false);
    expect(usesMacCommandForCtrl({ key: 't', ctrl: true })).toBe(false);
    expect(usesMacCommandForCtrl({ key: 'w', ctrl: true })).toBe(false);
    expect(usesMacCommandForCtrl({ key: 'l', ctrl: true })).toBe(false);
    expect(usesMacCommandForCtrl({ key: 'u', ctrl: true })).toBe(false);
    expect(usesMacCommandForCtrl({ key: 'F4', ctrl: true })).toBe(false);
  });

  it('formats structured ShortcutDefinitions distinctly for Windows and Mac', () => {
    expect(formatShortcutDefinition({ key: 's', ctrl: true }, 'windows')).toBe('Ctrl+S');
    expect(formatShortcutDefinition({ key: 's', ctrl: true }, 'mac')).toBe('⌘+S');

    expect(formatShortcutDefinition({ key: 'm', ctrl: true }, 'windows')).toBe('Ctrl+M');
    expect(formatShortcutDefinition({ key: 'm', ctrl: true }, 'mac')).toBe('⌃+M');

    expect(formatShortcutDefinition({ key: 'p', ctrl: true, shift: true }, 'windows')).toBe('Ctrl+Shift+P');
    expect(formatShortcutDefinition({ key: 'p', ctrl: true, shift: true }, 'mac')).toBe('⇧+⌘+P');

    expect(formatShortcutDefinition({ key: 'n', ctrl: true, alt: true }, 'windows')).toBe('Ctrl+Alt+N');
    expect(formatShortcutDefinition({ key: 'n', ctrl: true, alt: true }, 'mac')).toBe('⌥+⌘+N');

    expect(formatShortcutDefinition({ key: 'q', alt: true, shift: true }, 'windows')).toBe('Shift+Alt+Q');
    expect(formatShortcutDefinition({ key: 'q', alt: true, shift: true }, 'mac')).toBe('⌥+⇧+Q');

    expect(formatShortcutDefinition({ key: 'b', alt: true }, 'windows')).toBe('Alt+B');
    expect(formatShortcutDefinition({ key: 'b', alt: true }, 'mac')).toBe('⌥+B');

    expect(formatShortcutDefinition({ key: 'Delete' }, 'windows')).toBe('Del');
    expect(formatShortcutDefinition({ key: 'Delete' }, 'mac')).toBe('⌦');

    expect(formatShortcutParts({ key: '+' }, 'windows')).toEqual(['+']);
    expect(formatShortcutParts({ key: '+' }, 'mac')).toEqual(['+']);
  });

  it('formats shortcut strings while preserving spacing and leaving non-shortcuts untouched', () => {
    expect(formatShortcutString('Alt+B', 'windows')).toBe('Alt+B');
    expect(formatShortcutString('Alt+B', 'mac')).toBe('⌥+B');

    expect(formatShortcutString('Alt + T', 'windows')).toBe('Alt + T');
    expect(formatShortcutString('Alt + T', 'mac')).toBe('⌥ + T');

    expect(formatShortcutString('Ctrl+Z', 'windows')).toBe('Ctrl+Z');
    expect(formatShortcutString('Ctrl+Z', 'mac')).toBe('⌘+Z');

    expect(formatShortcutString('Ctrl+Shift+D', 'windows')).toBe('Ctrl+Shift+D');
    expect(formatShortcutString('Ctrl+Shift+D', 'mac')).toBe('⇧+⌘+D');

    expect(formatShortcutString('Ctrl+F5', 'windows')).toBe('Ctrl+F5');
    expect(formatShortcutString('Ctrl+F5', 'mac')).toBe('⌃+F5');

    expect(formatShortcutString('Shift+F5', 'windows')).toBe('Shift+F5');
    expect(formatShortcutString('Shift+F5', 'mac')).toBe('⇧+F5');

    expect(formatShortcutString('Alt+Shift+L', 'windows')).toBe('Alt+Shift+L');
    expect(formatShortcutString('Alt+Shift+L', 'mac')).toBe('⌥+⇧+L');

    expect(formatShortcutString('Shift+B/S/X', 'windows')).toBe('Shift+B/S/X');
    expect(formatShortcutString('Shift+B/S/X', 'mac')).toBe('⇧+B/S/X');

    expect(formatShortcutString('Del', 'windows')).toBe('Del');
    expect(formatShortcutString('Del', 'mac')).toBe('⌦');
    expect(formatShortcutString('Delete', 'windows')).toBe('Delete');
    expect(formatShortcutString('Delete', 'mac')).toBe('⌦');
    expect(formatShortcutString('Enter', 'windows')).toBe('Enter');
    expect(formatShortcutString('Enter', 'mac')).toBe('↵');

    // Prices, chevrons, single keys, and function keys remain unchanged.
    expect(formatShortcutString('1.0850', 'mac')).toBe('1.0850');
    expect(formatShortcutString('›', 'mac')).toBe('›');
    expect(formatShortcutString('F9', 'mac')).toBe('F9');
    expect(formatShortcutString('+', 'mac')).toBe('+');
    expect(formatShortcutString('-', 'mac')).toBe('-');
  });

  it('formats localized hints and embedded shortcuts in tooltips', () => {
    const tr = (key: string) => (key === 'Ctrl+S' ? 'Strg+S' : key);
    expect(formatLocalizedShortcutHint(tr, 'Ctrl+S', 'windows')).toBe('Strg+S');
    expect(formatLocalizedShortcutHint(tr, 'Ctrl+S', 'mac')).toBe('⌘+S');

    expect(
      formatShortcutInTooltip('No file was created. Press Ctrl+V to paste into Excel or another app.', 'windows'),
    ).toBe('No file was created. Press Ctrl+V to paste into Excel or another app.');
    expect(
      formatShortcutInTooltip('No file was created. Press Ctrl+V to paste into Excel or another app.', 'mac'),
    ).toBe('No file was created. Press ⌘+V to paste into Excel or another app.');

    expect(formatShortcutInTooltip('Zum Marktpreis kaufen (Umschalt+B)', 'windows')).toBe('Zum Marktpreis kaufen (Umschalt+B)');
    expect(formatShortcutInTooltip('Zum Marktpreis kaufen (Umschalt+B)', 'mac')).toBe('Zum Marktpreis kaufen (⇧+B)');
    expect(formatShortcutInTooltip('Play / Pause (Shift+↓)', 'mac')).toBe('Play / Pause (⇧+↓)');
    expect(formatShortcutInTooltip('Menu Bar → Trading accounts → Close (Shift+Alt+Q)', 'mac')).toBe(
      'Menu Bar → Trading accounts → Close (⌥+⇧+Q)',
    );
    expect(formatShortcutInTooltip('Menu Bar → RTX5 Terminal → Market Watch (Ctrl+M)', 'mac')).toBe(
      'Menu Bar → RTX5 Terminal → Market Watch (⌃+M)',
    );
  });

  it('formats display keys and produces platform-scoped search aliases', () => {
    expect(formatShortcutDisplayKey('Shift', 'windows')).toBe('Shift');
    expect(formatShortcutDisplayKey('Shift', 'mac')).toBe('⇧');
    expect(formatShortcutDisplayKey('Drag', 'mac')).toBe('Drag');

    const winAliases = getSearchableShortcutAliases({ key: 'p', ctrl: true }, 'windows');
    expect(winAliases).toContain('Ctrl+p');
    expect(winAliases.join(' ')).not.toMatch(/Cmd|Command|⌘/);

    const macAliases = getSearchableShortcutAliases({ key: 'p', ctrl: true }, 'mac');
    expect(macAliases).toContain('Cmd+p');
    expect(macAliases).toContain('Command+p');
    expect(macAliases).toContain('⌘+p');
  });
});
