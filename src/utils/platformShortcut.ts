export type ShortcutPlatform = 'mac' | 'windows';

export interface ShortcutComboSpec {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
}

interface NavigatorWithUAData {
  platform?: string;
  userAgent?: string;
  userAgentData?: {
    platform?: string;
  };
}

/**
 * Plain `Ctrl+<key>` shortcuts that map to OS- or browser-reserved `Cmd+<key>`
 * combinations on macOS (e.g. `Cmd+M` minimizes the window, `Cmd+F5` toggles
 * VoiceOver, `Cmd+N/T/W/L/U` control browser tabs/windows/source). On macOS,
 * these remain bound to physical `Control (⌃)` so every displayed shortcut
 * reliably works without colliding with macOS or browser chrome.
 */
const MAC_CTRL_RESERVED_PLAIN_KEYS = new Set([
  'm',
  'h',
  'q',
  'w',
  'n',
  't',
  'l',
  'u',
  'tab',
  'f4',
  'f5',
]);

const MODIFIER_ALIASES: Record<string, 'ctrl' | 'alt' | 'shift' | 'meta'> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  strg: 'ctrl',
  '⌃': 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  '⌥': 'alt',
  shift: 'shift',
  umschalt: 'shift',
  maj: 'shift',
  '⇧': 'shift',
  cmd: 'meta',
  command: 'meta',
  meta: 'meta',
  '⌘': 'meta',
};

const SHORTCUT_IN_TEXT_PATTERN =
  /(^|[^A-Za-z0-9_])((?:Ctrl|Strg|Control|Alt|Option|Opt|Shift|Umschalt|Maj|Cmd|Command)(?:\s*\+\s*(?:Ctrl|Strg|Control|Alt|Option|Opt|Shift|Umschalt|Maj|Cmd|Command))*\s*\+\s*(?:F(?:1\d|2[0-4]|[1-9])|[A-Za-z0-9]+(?:\/[A-Za-z0-9]+)*|[↑↓←→?+-]))/g;

/**
 * Detects whether the current runtime uses Apple keyboard conventions
 * (macOS, iPadOS, iOS) versus Windows/Linux/Android PC conventions.
 *
 * Checks User-Agent Client Hints (`navigator.userAgentData.platform`) first,
 * then `navigator.platform`, then `navigator.userAgent`. Does not match
 * jsdom's default `(darwin)` userAgent so automated tests stay deterministic
 * across macOS, Linux, and Windows hosts unless a platform is explicitly mocked.
 */
export function isMacPlatform(
  nav: NavigatorWithUAData | undefined = typeof navigator !== 'undefined'
    ? (navigator as unknown as NavigatorWithUAData)
    : undefined,
): boolean {
  if (!nav) return false;

  const uaDataPlatform = nav.userAgentData?.platform?.trim();
  if (uaDataPlatform) {
    return /mac|ios|iphone|ipad|ipod/i.test(uaDataPlatform);
  }

  const platform = nav.platform?.trim();
  if (platform) {
    return /mac|iphone|ipad|ipod/i.test(platform);
  }

  const userAgent = nav.userAgent || '';
  return /macintosh|mac os x|macos|iphone|ipad|ipod/i.test(userAgent);
}

export function getShortcutPlatform(
  nav?: NavigatorWithUAData,
): ShortcutPlatform {
  return isMacPlatform(nav) ? 'mac' : 'windows';
}

/**
 * Returns whether a `ctrl: true` shortcut maps to `Command (⌘)` on macOS.
 */
export function usesMacCommandForCtrl(shortcut: ShortcutComboSpec): boolean {
  if (!shortcut.ctrl || shortcut.meta) return false;
  const normalizedKey = shortcut.key.toLowerCase();
  if (
    !shortcut.alt &&
    !shortcut.shift &&
    MAC_CTRL_RESERVED_PLAIN_KEYS.has(normalizedKey)
  ) {
    return false;
  }
  return true;
}

export function resolveShortcutModifiers(
  shortcut: ShortcutComboSpec,
  platform: ShortcutPlatform = getShortcutPlatform(),
): { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean } {
  const ctrl = Boolean(shortcut.ctrl);
  const shift = Boolean(shortcut.shift);
  const alt = Boolean(shortcut.alt);
  const meta = Boolean(shortcut.meta);

  if (platform === 'mac' && usesMacCommandForCtrl(shortcut)) {
    return { ctrl: false, shift, alt, meta: true };
  }

  return { ctrl, shift, alt, meta };
}

export function formatShortcutKey(
  key: string,
  platform: ShortcutPlatform = getShortcutPlatform(),
): string {
  const normalized = key.toLowerCase();
  if (normalized === 'delete' || normalized === 'del') {
    return platform === 'mac' ? '⌦' : 'Del';
  }
  const keyMap: Record<string, string> = {
    ' ': 'Space',
    space: 'Space',
    arrowup: '↑',
    arrowdown: '↓',
    arrowleft: '←',
    arrowright: '→',
    escape: 'Esc',
    esc: 'Esc',
    backspace: '⌫',
    enter: '↵',
    return: '↵',
    tab: '⇥',
  };
  return keyMap[normalized] || key.toUpperCase();
}

export function formatShortcutDisplayKey(
  key: string,
  platform: ShortcutPlatform = getShortcutPlatform(),
): string {
  if (platform !== 'mac') return key;
  const normalized = key.trim().toLowerCase();
  if (normalized === 'shift') return '⇧';
  if (normalized === 'alt' || normalized === 'option' || normalized === 'opt') return '⌥';
  if (normalized === 'ctrl' || normalized === 'control') return '⌃';
  if (normalized === 'cmd' || normalized === 'command' || normalized === 'meta') return '⌘';
  if (normalized === 'delete' || normalized === 'del') return '⌦';
  if (normalized === 'backspace') return '⌫';
  if (normalized === 'enter' || normalized === 'return') return '↵';
  if (normalized === 'tab') return '⇥';
  return key;
}

export function formatShortcutParts(
  shortcut: ShortcutComboSpec,
  platform: ShortcutPlatform = getShortcutPlatform(),
): string[] {
  const resolved = resolveShortcutModifiers(shortcut, platform);
  const parts: string[] = [];

  if (platform === 'mac') {
    // Apple HIG modifier order: Control, Option, Shift, Command.
    if (resolved.ctrl) parts.push('⌃');
    if (resolved.alt) parts.push('⌥');
    if (resolved.shift) parts.push('⇧');
    if (resolved.meta) parts.push('⌘');
  } else {
    if (resolved.ctrl) parts.push('Ctrl');
    if (resolved.shift) parts.push('Shift');
    if (resolved.alt) parts.push('Alt');
    if (resolved.meta) parts.push('Cmd');
  }

  parts.push(formatShortcutKey(shortcut.key, platform));
  return parts;
}

export function formatShortcutDefinition(
  shortcut: ShortcutComboSpec,
  platform: ShortcutPlatform = getShortcutPlatform(),
): string {
  return formatShortcutParts(shortcut, platform).join('+');
}

/**
 * Formats a shortcut string (e.g. `'Ctrl+S'`, `'Alt + T'`, `'Shift+Alt+Q'`,
 * `'Delete'`, `'Del'`) for the active platform while leaving non-shortcut
 * strings (such as prices `'1.0850'` or chevrons `'›'`) untouched.
 */
export function formatShortcutString(
  combo: string,
  platform: ShortcutPlatform = getShortcutPlatform(),
): string {
  if (!combo) return combo;
  const trimmed = combo.trim();
  if (!trimmed) return combo;

  const standaloneLower = trimmed.toLowerCase();
  if (standaloneLower === 'delete' || standaloneLower === 'del') {
    return platform === 'mac' ? '⌦' : trimmed;
  }
  if (standaloneLower === 'enter' || standaloneLower === 'return') {
    return platform === 'mac' ? '↵' : trimmed;
  }
  if (standaloneLower === 'backspace') {
    return platform === 'mac' ? '⌫' : trimmed;
  }

  if (!trimmed.includes('+')) return combo;

  const separator = /\s+\+\s+/.test(trimmed) ? ' + ' : '+';
  const rawTokens = trimmed.split(/\s*\+\s*(?!$)/);
  if (rawTokens.length < 2) return combo;

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let hasMacInputToken = false;
  const keyTokens: string[] = [];

  for (let index = 0; index < rawTokens.length; index += 1) {
    const token = rawTokens[index].trim();
    const mapped = index < rawTokens.length - 1 ? MODIFIER_ALIASES[token.toLowerCase()] : undefined;
    if (mapped) {
      if (mapped === 'ctrl') ctrl = true;
      else if (mapped === 'alt') alt = true;
      else if (mapped === 'shift') shift = true;
      else if (mapped === 'meta') meta = true;
      if (/^(cmd|command|meta|option|opt|control|⌘|⌥|⌃|⇧)$/i.test(token)) {
        hasMacInputToken = true;
      }
    } else {
      keyTokens.push(token);
    }
  }

  const hasModifier = ctrl || alt || shift || meta;
  if (!hasModifier || keyTokens.length !== 1) return combo;

  const rawKey = keyTokens[0];
  if (platform === 'windows' && !hasMacInputToken) {
    return combo;
  }

  const resolved = resolveShortcutModifiers({ key: rawKey, ctrl, alt, shift, meta }, platform);
  const parts: string[] = [];

  if (platform === 'mac') {
    if (resolved.ctrl) parts.push('⌃');
    if (resolved.alt) parts.push('⌥');
    if (resolved.shift) parts.push('⇧');
    if (resolved.meta) parts.push('⌘');
  } else {
    if (resolved.ctrl) parts.push('Ctrl');
    if (resolved.shift) parts.push('Shift');
    if (resolved.alt) parts.push('Alt');
    if (resolved.meta) parts.push('Cmd');
  }

  const keyLower = rawKey.toLowerCase();
  const formattedKey =
    keyLower === 'delete' || keyLower === 'del'
      ? platform === 'mac' ? '⌦' : rawKey
      : keyLower === 'enter' || keyLower === 'return'
        ? '↵'
        : keyLower === 'backspace'
          ? '⌫'
          : keyLower === 'tab'
            ? '⇥'
            : rawKey;

  parts.push(formattedKey);
  return parts.join(separator);
}

/**
 * Formats a localized menu shortcut hint:
 * - On Windows/Linux, returns `tr(key)` to preserve locale-specific key names
 *   (e.g. `Strg+S` in German, `Ctrl+Maj+D` in French).
 * - On macOS/iOS, returns standard Apple shortcut symbols (`⌘+S`, `⌃+F5`, etc.).
 */
export function formatLocalizedShortcutHint(
  tr: (key: string) => string,
  shortcutKey: string,
  platform: ShortcutPlatform = getShortcutPlatform(),
): string {
  if (platform === 'mac') {
    return formatShortcutString(shortcutKey, 'mac');
  }
  return tr(shortcutKey);
}

/**
 * Converts embedded shortcut combinations inside translated tooltips, hints,
 * or search location paths to macOS equivalents on Apple platforms while
 * leaving Windows/Linux text completely unchanged.
 */
export function formatShortcutInTooltip(
  text: string,
  platform: ShortcutPlatform = getShortcutPlatform(),
): string {
  if (platform !== 'mac' || !text) return text;
  return text.replace(
    SHORTCUT_IN_TEXT_PATTERN,
    (_full, prefix: string, combo: string) => `${prefix}${formatShortcutString(combo, 'mac')}`,
  );
}

/**
 * Returns platform-appropriate searchable alias phrases (both symbols and
 * words) for ShortcutHelpDialog filtering. Windows never indexes Mac-only
 * modifier names (`Cmd`/`Option`), and Mac indexes both Mac symbols (`⌘`,
 * `⌥`, `⌃`, `⇧`) and Mac words (`Cmd`/`Command`, `Option`/`Opt`, `Control`,
 * `Shift`).
 */
export function getSearchableShortcutAliases(
  shortcut: ShortcutComboSpec,
  platform: ShortcutPlatform = getShortcutPlatform(),
): string[] {
  const resolved = resolveShortcutModifiers(shortcut, platform);
  const keyLower = shortcut.key.toLowerCase();
  const keyAliases =
    keyLower === 'delete'
      ? platform === 'mac' ? ['⌦', 'Delete', 'Del'] : ['Del', 'Delete']
      : keyLower === 'enter'
        ? platform === 'mac' ? ['↵', 'Return', 'Enter'] : ['↵', 'Enter']
        : keyLower === 'backspace'
          ? ['⌫', 'Backspace', ...(platform === 'mac' ? ['Delete'] : [])]
          : keyLower === 'tab'
            ? ['⇥', 'Tab']
            : keyLower === 'escape'
              ? ['Esc', 'Escape']
              : [shortcut.key];

  if (platform === 'mac') {
    const primaryWords = [
      resolved.ctrl && 'Control',
      resolved.alt && 'Option',
      resolved.shift && 'Shift',
      resolved.meta && 'Cmd',
    ].filter(Boolean) as string[];
    const altWords = [
      resolved.ctrl && 'Ctrl',
      resolved.alt && 'Opt',
      resolved.shift && 'Shift',
      resolved.meta && 'Command',
    ].filter(Boolean) as string[];
    const symbols = [
      resolved.ctrl && '⌃',
      resolved.alt && '⌥',
      resolved.shift && '⇧',
      resolved.meta && '⌘',
    ].filter(Boolean) as string[];

    return [
      ...keyAliases.flatMap((keyName) => [
        [...primaryWords, keyName].join('+'),
        [...primaryWords, keyName].join(' '),
        [...altWords, keyName].join('+'),
        [...altWords, keyName].join(' '),
        [...symbols, keyName].join('+'),
        [...symbols, keyName].join(' '),
      ]),
    ];
  }

  const winWords = [
    resolved.ctrl && 'Ctrl',
    resolved.shift && 'Shift',
    resolved.alt && 'Alt',
    resolved.meta && 'Cmd',
  ].filter(Boolean) as string[];

  return keyAliases.flatMap((keyName) => [
    [...winWords, keyName].join('+'),
    [...winWords, keyName].join(' '),
  ]);
}
