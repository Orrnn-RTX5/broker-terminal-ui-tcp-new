/* Copyright (c) 2026 Orrnn */

import type * as MonacoNs from 'monaco-editor/editor/editor.api';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { ORRNN_API_CATALOG, type OrrnnApiEntry } from './orrnnApiCatalog';
import type { OrrnnDiagnostic } from './orrnnCompilerService';

export const ORRNN_LANGUAGE_ID = 'orrnnscript';

export const ORRNN_MONACO_THEMES = {
  dark: 'orrnn-dark',
  light: 'orrnn-light',
} as const;

export type OrrnnMonacoThemeId = (typeof ORRNN_MONACO_THEMES)[keyof typeof ORRNN_MONACO_THEMES];

export const ORRNN_MONACO_KEYWORDS: readonly string[] = [
  'indicator',
  'algo',
  'strategy',
  'let',
  'var',
  'varip',
  'const',
  'fn',
  'function',
  'state',
  'if',
  'else',
  'switch',
  'case',
  'default',
  'for',
  'while',
  'in',
  'to',
  'by',
  'break',
  'continue',
  'return',
  'import',
  'export',
  'from',
  'as',
  'and',
  'or',
  'not',
];

export const ORRNN_MONACO_TYPES: readonly string[] = [
  'int',
  'float',
  'bool',
  'string',
  'color',
  'array',
  'map',
  'matrix',
  'tuple',
  'box',
  'line',
  'label',
  'table',
  'polyline',
  'plot',
  'void',
  'series',
  'simple',
];

export const ORRNN_MONACO_CONSTANTS: readonly string[] = [
  'true',
  'false',
  'na',
  'null',
  'INF',
  'NAN',
  'PI',
  'E',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'hl2',
  'hlc3',
  'ohlc4',
  'bar_index',
  'last_bar_index',
  'time',
  'time_close',
  'is_realtime',
  'is_last_bar',
  'is_confirmed',
  'is_first_bar',
  'is_history',
  'bid',
  'ask',
  'spread',
  'point',
  'digits',
  'symbol',
  'timeframe',
  'timeframe_seconds',
  'balance',
  'equity',
  'margin',
  'free_margin',
  'margin_level',
  'profit',
  'open_positions',
];

const API_FUNCTION_NAMES: readonly string[] = Array.from(
  new Set(ORRNN_API_CATALOG.map((entry) => entry.name)),
);

const TOP_LEVEL_FUNCTIONS: readonly string[] = API_FUNCTION_NAMES.filter(
  (name) => !name.includes('.'),
);

const API_NAMESPACES: readonly string[] = Array.from(
  new Set(
    API_FUNCTION_NAMES.filter((name) => name.includes('.')).map((name) => name.split('.')[0]),
  ),
);

const API_ENTRY_MAP = new Map<string, OrrnnApiEntry>(
  ORRNN_API_CATALOG.map((entry) => [entry.name, entry]),
);

function cssColorFromRgbBytes(r: number, g: number, b: number, a?: number): string {
  const byteHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  const prefix = String.fromCharCode(35);
  const base = `${prefix}${byteHex(r)}${byteHex(g)}${byteHex(b)}`;
  return a === undefined ? base : `${base}${byteHex(a)}`;
}

function normalizeCssColorToHex(raw: string, fallback: string): string {
  const val = (raw || '').trim();
  const hashChar = String.fromCharCode(35);
  if (val.startsWith(hashChar) && (val.length === 7 || val.length === 9)) {
    return val;
  }
  if (val.startsWith(hashChar) && val.length === 4) {
    return `${hashChar}${val[1]}${val[1]}${val[2]}${val[2]}${val[3]}${val[3]}`;
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)(?:\s*[/,]\s*([\d.]+%?))?\s*\)$/i.exec(val);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (rgbMatch[4] !== undefined) {
      const alphaRaw = rgbMatch[4];
      const alphaFrac = alphaRaw.endsWith('%') ? Number(alphaRaw.slice(0, -1)) / 100 : Number(alphaRaw);
      return cssColorFromRgbBytes(r, g, b, alphaFrac * 255);
    }
    return cssColorFromRgbBytes(r, g, b);
  }
  return fallback;
}

function stripLeadingHash(color: string): string {
  const hashChar = String.fromCharCode(35);
  return color.startsWith(hashChar) ? color.slice(1) : color;
}

const DEFAULT_DARK_TOKENS = {
  bg: cssColorFromRgbBytes(9, 9, 11),
  fg: cssColorFromRgbBytes(228, 228, 231),
  lineNum: cssColorFromRgbBytes(113, 113, 122),
  activeLineNum: cssColorFromRgbBytes(212, 212, 216),
  activeLineBg: cssColorFromRgbBytes(24, 24, 27),
  selection: cssColorFromRgbBytes(38, 79, 120),
  selectionInactive: cssColorFromRgbBytes(38, 79, 120, 128),
  cursor: cssColorFromRgbBytes(255, 255, 255),
  indentGuide: cssColorFromRgbBytes(39, 39, 42),
  activeIndentGuide: cssColorFromRgbBytes(63, 63, 70),
  border: cssColorFromRgbBytes(39, 39, 42),
  scrollbar: cssColorFromRgbBytes(63, 63, 70),
  scrollbarHover: cssColorFromRgbBytes(82, 82, 91),
  widgetBg: cssColorFromRgbBytes(17, 17, 20),
  widgetBorder: cssColorFromRgbBytes(39, 39, 42),
  matchBracketBg: cssColorFromRgbBytes(39, 39, 42),
  matchBracketBorder: cssColorFromRgbBytes(82, 82, 91),
  keyword: cssColorFromRgbBytes(199, 146, 234),
  fn: cssColorFromRgbBytes(130, 170, 255),
  str: cssColorFromRgbBytes(152, 195, 121),
  num: cssColorFromRgbBytes(229, 192, 123),
  param: cssColorFromRgbBytes(240, 113, 120),
  variable: cssColorFromRgbBytes(228, 228, 231),
  comment: cssColorFromRgbBytes(113, 113, 122),
  operator: cssColorFromRgbBytes(171, 178, 191),
  type: cssColorFromRgbBytes(86, 182, 194),
  constant: cssColorFromRgbBytes(229, 192, 123),
  error: cssColorFromRgbBytes(239, 83, 80),
  warning: cssColorFromRgbBytes(229, 192, 123),
  bracket1: cssColorFromRgbBytes(229, 192, 123),
  bracket2: cssColorFromRgbBytes(199, 146, 234),
  bracket3: cssColorFromRgbBytes(86, 182, 194),
};

const DEFAULT_LIGHT_TOKENS = {
  bg: cssColorFromRgbBytes(255, 255, 255),
  fg: cssColorFromRgbBytes(24, 24, 27),
  lineNum: cssColorFromRgbBytes(113, 113, 122),
  activeLineNum: cssColorFromRgbBytes(24, 24, 27),
  activeLineBg: cssColorFromRgbBytes(244, 244, 245),
  selection: cssColorFromRgbBytes(173, 214, 255),
  selectionInactive: cssColorFromRgbBytes(173, 214, 255, 128),
  cursor: cssColorFromRgbBytes(24, 24, 27),
  indentGuide: cssColorFromRgbBytes(228, 228, 231),
  activeIndentGuide: cssColorFromRgbBytes(212, 212, 216),
  border: cssColorFromRgbBytes(228, 228, 231),
  scrollbar: cssColorFromRgbBytes(212, 212, 216),
  scrollbarHover: cssColorFromRgbBytes(161, 161, 170),
  widgetBg: cssColorFromRgbBytes(250, 250, 250),
  widgetBorder: cssColorFromRgbBytes(228, 228, 231),
  matchBracketBg: cssColorFromRgbBytes(228, 228, 231),
  matchBracketBorder: cssColorFromRgbBytes(161, 161, 170),
  keyword: cssColorFromRgbBytes(139, 61, 255),
  fn: cssColorFromRgbBytes(9, 105, 218),
  str: cssColorFromRgbBytes(26, 127, 55),
  num: cssColorFromRgbBytes(154, 91, 0),
  param: cssColorFromRgbBytes(207, 34, 46),
  variable: cssColorFromRgbBytes(24, 24, 27),
  comment: cssColorFromRgbBytes(110, 119, 129),
  operator: cssColorFromRgbBytes(75, 85, 99),
  type: cssColorFromRgbBytes(13, 115, 119),
  constant: cssColorFromRgbBytes(154, 91, 0),
  error: cssColorFromRgbBytes(211, 47, 47),
  warning: cssColorFromRgbBytes(180, 83, 9),
  bracket1: cssColorFromRgbBytes(154, 91, 0),
  bracket2: cssColorFromRgbBytes(139, 61, 255),
  bracket3: cssColorFromRgbBytes(13, 115, 119),
};

export type OrrnnResolvedPalette = typeof DEFAULT_DARK_TOKENS;

export function detectTerminalLightTheme(): boolean {
  if (typeof document === 'undefined') return false;
  const docEl = document.documentElement;
  const body = document.body;
  return (
    docEl.classList.contains('rtx-skin-untitled-light') ||
    docEl.classList.contains('theme-light') ||
    Boolean(body?.classList.contains('theme-light')) ||
    Boolean(body?.classList.contains('rtx-skin-untitled-light')) ||
    docEl.getAttribute('data-theme') === 'light'
  );
}

export function readOrrnnEditorCssFont(): string {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const val = window.getComputedStyle(document.documentElement).getPropertyValue('--orrnn-editor-font').trim();
    if (val) return val;
  }
  return "'JetBrains Mono', ui-monospace, 'Cascadia Mono', Consolas, monospace";
}

export function resolveOrrnnPaletteFromCss(isLight: boolean): OrrnnResolvedPalette {
  const defaults = isLight ? DEFAULT_LIGHT_TOKENS : DEFAULT_DARK_TOKENS;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { ...defaults };
  }
  // Only read live computed CSS vars when active DOM matches the requested mode
  const domIsLight = detectTerminalLightTheme();
  if (domIsLight !== isLight) {
    return { ...defaults };
  }
  const style = window.getComputedStyle(document.documentElement);
  const readVar = (cssVar: string, fb: string) =>
    normalizeCssColorToHex(style.getPropertyValue(cssVar), fb);

  return {
    bg: readVar('--orrnn-editor-bg', defaults.bg),
    fg: readVar('--orrnn-editor-fg', defaults.fg),
    lineNum: readVar('--orrnn-editor-line-num', defaults.lineNum),
    activeLineNum: readVar('--orrnn-editor-active-line-num', defaults.activeLineNum),
    activeLineBg: readVar('--orrnn-editor-line-active', defaults.activeLineBg),
    selection: readVar('--orrnn-editor-selection', defaults.selection),
    selectionInactive: readVar('--orrnn-editor-selection-inactive', defaults.selectionInactive),
    cursor: readVar('--orrnn-editor-caret', defaults.cursor),
    indentGuide: readVar('--orrnn-editor-indent-guide', defaults.indentGuide),
    activeIndentGuide: readVar('--orrnn-editor-active-indent-guide', defaults.activeIndentGuide),
    border: readVar('--orrnn-editor-border', defaults.border),
    scrollbar: readVar('--orrnn-editor-scrollbar', defaults.scrollbar),
    scrollbarHover: readVar('--orrnn-editor-scrollbar-hover', defaults.scrollbarHover),
    widgetBg: readVar('--orrnn-editor-widget-bg', defaults.widgetBg),
    widgetBorder: readVar('--orrnn-editor-widget-border', defaults.widgetBorder),
    matchBracketBg: readVar('--orrnn-editor-match-bracket-bg', defaults.matchBracketBg),
    matchBracketBorder: readVar('--orrnn-editor-match-bracket-border', defaults.matchBracketBorder),
    keyword: readVar('--orrnn-syntax-keyword', defaults.keyword),
    fn: readVar('--orrnn-syntax-function', defaults.fn),
    str: readVar('--orrnn-syntax-string', defaults.str),
    num: readVar('--orrnn-syntax-number', defaults.num),
    param: readVar('--orrnn-syntax-param', defaults.param),
    variable: readVar('--orrnn-syntax-variable', defaults.variable),
    comment: readVar('--orrnn-syntax-comment', defaults.comment),
    operator: readVar('--orrnn-syntax-operator', defaults.operator),
    type: readVar('--orrnn-syntax-type', defaults.type),
    constant: readVar('--orrnn-syntax-constant', defaults.constant),
    error: readVar('--orrnn-syntax-error', defaults.error),
    warning: readVar('--orrnn-syntax-warning', defaults.warning),
    bracket1: readVar('--orrnn-syntax-bracket-1', defaults.bracket1),
    bracket2: readVar('--orrnn-syntax-bracket-2', defaults.bracket2),
    bracket3: readVar('--orrnn-syntax-bracket-3', defaults.bracket3),
  };
}

function buildMonacoThemeData(
  base: 'vs-dark' | 'vs',
  palette: OrrnnResolvedPalette,
): MonacoNs.editor.IStandaloneThemeData {
  return {
    base,
    inherit: false,
    rules: [
      { token: '', foreground: stripLeadingHash(palette.fg) },
      { token: 'keyword', foreground: stripLeadingHash(palette.keyword) },
      { token: 'entity.name.function', foreground: stripLeadingHash(palette.fn) },
      { token: 'support.function', foreground: stripLeadingHash(palette.fn) },
      { token: 'string', foreground: stripLeadingHash(palette.str) },
      { token: 'string.escape', foreground: stripLeadingHash(palette.constant) },
      { token: 'number', foreground: stripLeadingHash(palette.num) },
      { token: 'variable.parameter', foreground: stripLeadingHash(palette.param) },
      { token: 'variable', foreground: stripLeadingHash(palette.variable) },
      { token: 'comment', foreground: stripLeadingHash(palette.comment), fontStyle: 'italic' },
      { token: 'operator', foreground: stripLeadingHash(palette.operator) },
      { token: 'delimiter', foreground: stripLeadingHash(palette.operator) },
      { token: 'type', foreground: stripLeadingHash(palette.type) },
      { token: 'constant', foreground: stripLeadingHash(palette.constant) },
      { token: 'invalid', foreground: stripLeadingHash(palette.error) },
    ],
    colors: {
      'editor.background': palette.bg,
      'editor.foreground': palette.fg,
      'editorGutter.background': palette.bg,
      'editorLineNumber.foreground': palette.lineNum,
      'editorLineNumber.activeForeground': palette.activeLineNum,
      'editor.lineHighlightBackground': palette.activeLineBg,
      'editor.lineHighlightBorder': palette.activeLineBg,
      'editor.selectionBackground': palette.selection,
      'editor.inactiveSelectionBackground': palette.selectionInactive,
      'editorCursor.foreground': palette.cursor,
      'editorIndentGuide.background1': palette.indentGuide,
      'editorIndentGuide.activeBackground1': palette.activeIndentGuide,
      'editorWidget.background': palette.widgetBg,
      'editorWidget.border': palette.widgetBorder,
      'editorWidget.foreground': palette.fg,
      'editorSuggestWidget.background': palette.widgetBg,
      'editorSuggestWidget.border': palette.widgetBorder,
      'editorSuggestWidget.foreground': palette.fg,
      'editorSuggestWidget.selectedBackground': palette.activeLineBg,
      'editorSuggestWidget.highlightForeground': palette.fn,
      'editorHoverWidget.background': palette.widgetBg,
      'editorHoverWidget.border': palette.widgetBorder,
      'editorBracketMatch.background': palette.matchBracketBg,
      'editorBracketMatch.border': palette.matchBracketBorder,
      'editorBracketHighlight.foreground1': palette.bracket1,
      'editorBracketHighlight.foreground2': palette.bracket2,
      'editorBracketHighlight.foreground3': palette.bracket3,
      'editorError.foreground': palette.error,
      'editorWarning.foreground': palette.warning,
      'editorOverviewRuler.border': palette.border,
      'scrollbarSlider.background': palette.scrollbar,
      'scrollbarSlider.hoverBackground': palette.scrollbarHover,
      'scrollbarSlider.activeBackground': palette.scrollbarHover,
      'minimap.background': palette.bg,
    },
  };
}

let workersConfigured = false;
export function configureMonacoWorkers(): void {
  if (workersConfigured || typeof globalThis === 'undefined' || typeof Worker === 'undefined') {
    return;
  }
  const g = globalThis as typeof globalThis & {
    MonacoEnvironment?: { getWorker: (_workerId: string, label: string) => Worker };
  };
  g.MonacoEnvironment = {
    getWorker() {
      return new EditorWorker();
    },
  };
  workersConfigured = true;
}

export function buildOrrnnMonarchTokensProvider(): MonacoNs.languages.IMonarchLanguage {
  const hashChar = String.fromCharCode(35);
  const hexColorRegex = new RegExp(`${hashChar}[0-9a-fA-F]{3,8}\\b`);
  return {
    defaultToken: 'variable',
    keywords: [...ORRNN_MONACO_KEYWORDS],
    typeKeywords: [...ORRNN_MONACO_TYPES],
    constants: [...ORRNN_MONACO_CONSTANTS],
    builtinFunctions: [...TOP_LEVEL_FUNCTIONS],
    namespaces: [...API_NAMESPACES],
    operators: [
      '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '->', '=>',
      '=', '+', '-', '*', '/', '%', '<', '>', '!', '?', ':',
    ],
    symbols: /[=><!~?:&|+\-*\/\^%]+/,
    escapes: /\\(?:[abfnrtv\\"']|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4})/,

    tokenizer: {
      root: [
        // Whitespace
        [/[ \t\r\n]+/, 'white'],

        // Comments (single-line & block)
        [/\/\/.*$/, 'comment'],
        [/\/\*/, 'comment', '@comment'],

        // Dotted function calls such as ta.ema(...) or strategy.entry(...)
        [/([a-zA-Z_]\w*)(\.)([a-zA-Z_]\w*)(?=\s*\()/, [
          'entity.name.function',
          'operator',
          'entity.name.function',
        ]],

        // Dotted namespace constants such as strategy.long or color.green
        [/([a-zA-Z_]\w*)(\.)([a-zA-Z_]\w*)/, {
          cases: {
            '$1@namespaces': ['entity.name.function', 'operator', 'constant'],
            '@default': ['variable', 'operator', 'variable'],
          },
        }],

        // Named parameters inside calls (ident = value, excluding == and =>)
        [/[a-zA-Z_]\w*(?=\s*=[^=>])/, 'variable.parameter'],

        // Identifier before ( is a function call
        [/[a-zA-Z_]\w*(?=\s*\()/, {
          cases: {
            '@keywords': 'keyword',
            '@typeKeywords': 'type',
            '@default': 'entity.name.function',
          },
        }],

        // Type annotations after colon: `: float`
        [/(:\s*)([a-zA-Z_]\w*)/, ['operator', 'type']],

        // Keywords, data types, built-in constants & market fields, variables
        [/[a-zA-Z_]\w*/, {
          cases: {
            '@keywords': 'keyword',
            '@typeKeywords': 'type',
            '@constants': 'constant',
            '@builtinFunctions': 'entity.name.function',
            '@default': 'variable',
          },
        }],

        // Hex color literals
        [hexColorRegex, 'number'],

        // Numbers (float, sci, integer, underscore separators)
        [/\d[\d_]*\.\d[\d_]*(?:[eE][+-]?\d+)?/, 'number'],
        [/\.\d[\d_]*(?:[eE][+-]?\d+)?/, 'number'],
        [/\d[\d_]*(?:[eE][+-]?\d+)?/, 'number'],

        // Strings
        [/"([^"\\]|\\.)*$/, 'invalid'],
        [/'([^'\\]|\\.)*$/, 'invalid'],
        [/"/, 'string', '@stringDouble'],
        [/'/, 'string', '@stringSingle'],

        // Brackets & punctuation
        [/[{}()\[\]]/, '@brackets'],
        [/[,.]/, 'delimiter'],
        [/[;]/, 'delimiter'],

        // Operators
        [/@symbols/, {
          cases: {
            '@operators': 'operator',
            '@default': 'operator',
          },
        }],
      ],

      comment: [
        [/[^/*]+/, 'comment'],
        [/\/\*/, 'comment', '@push'],
        [/\*\//, 'comment', '@pop'],
        [/[/*]/, 'comment'],
      ],

      stringDouble: [
        [/[^\\"]+/, 'string'],
        [/@escapes/, 'string.escape'],
        [/\\./, 'string.escape'],
        [/"/, 'string', '@pop'],
      ],

      stringSingle: [
        [/[^\\']+/, 'string'],
        [/@escapes/, 'string.escape'],
        [/\\./, 'string.escape'],
        [/'/, 'string', '@pop'],
      ],
    },
  };
}

function parseParameterLabels(signature: string): MonacoNs.languages.ParameterInformation[] {
  const openIdx = signature.indexOf('(');
  const closeIdx = signature.lastIndexOf(')');
  if (openIdx === -1 || closeIdx <= openIdx) return [];
  const inner = signature.slice(openIdx + 1, closeIdx).trim();
  if (!inner) return [];
  return inner.split(',').map((part) => ({ label: part.trim() })).filter((p) => p.label.length > 0);
}

function findActiveCallAtPosition(lineUpToCursor: string): { entry: OrrnnApiEntry; paramIndex: number } | null {
  let depth = 0;
  let commaCount = 0;
  for (let i = lineUpToCursor.length - 1; i >= 0; i -= 1) {
    const ch = lineUpToCursor[i];
    if (ch === ')') {
      depth += 1;
    } else if (ch === '(') {
      if (depth === 0) {
        const beforeParen = lineUpToCursor.slice(0, i).trimEnd();
        const identMatch = /([a-zA-Z_][a-zA-Z0-9_.]*)$/.exec(beforeParen);
        if (!identMatch) return null;
        const entry = API_ENTRY_MAP.get(identMatch[1]);
        return entry ? { entry, paramIndex: commaCount } : null;
      }
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      commaCount += 1;
    }
  }
  return null;
}

let languageRegistered = false;
export function registerOrrnnMonacoLanguage(monaco: typeof MonacoNs): void {
  if (languageRegistered) return;
  languageRegistered = true;

  monaco.languages.register({ id: ORRNN_LANGUAGE_ID });

  monaco.languages.setLanguageConfiguration(ORRNN_LANGUAGE_ID, {
    comments: {
      lineComment: '//',
      blockComment: ['/*', '*/'],
    },
    brackets: [
      ['{', '}'],
      ['[', ']'],
      ['(', ')'],
    ],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"', notIn: ['string'] },
      { open: "'", close: "'", notIn: ['string'] },
    ],
    surroundingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
    ],
    folding: {
      markers: {
        start: /^\s*\/\/\s*#?region\b/,
        end: /^\s*\/\/\s*#?endregion\b/,
      },
    },
    indentationRules: {
      increaseIndentPattern: /\{\s*(?:\/\/.*)?$/,
      decreaseIndentPattern: /^\s*\}/,
    },
  });

  monaco.languages.setMonarchTokensProvider(ORRNN_LANGUAGE_ID, buildOrrnnMonarchTokensProvider());

  monaco.languages.registerCompletionItemProvider(ORRNN_LANGUAGE_ID, {
    triggerCharacters: ['.'],
    provideCompletionItems(model, position) {
      const textUntil = model.getValueInRange({
        startLineNumber: position.lineNumber,
        startColumn: 1,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      });
      const word = model.getWordUntilPosition(position);
      const nsPrefixMatch = /([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z0-9_]*)$/.exec(textUntil);

      if (nsPrefixMatch) {
        const ns = nsPrefixMatch[1];
        const partial = nsPrefixMatch[2];
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: position.column - partial.length,
          endColumn: position.column,
        };
        const matches = ORRNN_API_CATALOG.filter((entry) => entry.name.startsWith(`${ns}.`));
        return {
          suggestions: matches.map((entry) => {
            const member = entry.name.slice(ns.length + 1);
            const hasArgs = entry.signature.includes('(');
            return {
              label: member,
              kind: monaco.languages.CompletionItemKind.Function,
              detail: entry.signature,
              documentation: entry.summary,
              insertText: hasArgs ? `${member}($0)` : member,
              insertTextRules: hasArgs
                ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                : undefined,
              range,
            };
          }),
        };
      }

      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };

      const apiSuggestions: MonacoNs.languages.CompletionItem[] = ORRNN_API_CATALOG.map((entry) => ({
        label: entry.name,
        kind: entry.name.includes('.')
          ? monaco.languages.CompletionItemKind.Method
          : monaco.languages.CompletionItemKind.Function,
        detail: entry.signature,
        documentation: entry.summary,
        insertText: entry.signature.includes('(') ? `${entry.name}($0)` : entry.name,
        insertTextRules: entry.signature.includes('(')
          ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
          : undefined,
        range,
      }));

      const kwSuggestions: MonacoNs.languages.CompletionItem[] = ORRNN_MONACO_KEYWORDS.map((kw) => ({
        label: kw,
        kind: monaco.languages.CompletionItemKind.Keyword,
        insertText: kw,
        range,
      }));

      const typeSuggestions: MonacoNs.languages.CompletionItem[] = ORRNN_MONACO_TYPES.map((t) => ({
        label: t,
        kind: monaco.languages.CompletionItemKind.TypeParameter,
        insertText: t,
        range,
      }));

      const constSuggestions: MonacoNs.languages.CompletionItem[] = ORRNN_MONACO_CONSTANTS.map((c) => ({
        label: c,
        kind: monaco.languages.CompletionItemKind.Constant,
        insertText: c,
        range,
      }));

      return {
        suggestions: [
          ...apiSuggestions,
          ...kwSuggestions,
          ...typeSuggestions,
          ...constSuggestions,
        ],
      };
    },
  });

  monaco.languages.registerSignatureHelpProvider(ORRNN_LANGUAGE_ID, {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [','],
    provideSignatureHelp(model, position) {
      const lineUpTo = model.getValueInRange({
        startLineNumber: position.lineNumber,
        startColumn: 1,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      });
      const call = findActiveCallAtPosition(lineUpTo);
      if (!call) return null;
      const params = parseParameterLabels(call.entry.signature);
      return {
        value: {
          signatures: [
            {
              label: call.entry.signature,
              documentation: `${call.entry.category}: ${call.entry.summary}`,
              parameters: params,
            },
          ],
          activeSignature: 0,
          activeParameter: Math.min(call.paramIndex, Math.max(0, params.length - 1)),
        },
        dispose() {},
      };
    },
  });

  monaco.languages.registerHoverProvider(ORRNN_LANGUAGE_ID, {
    provideHover(model, position) {
      const lineContent = model.getLineContent(position.lineNumber);
      const colZero = position.column - 1;
      let start = colZero;
      let end = colZero;
      while (start > 0 && /[a-zA-Z0-9_.]/.test(lineContent[start - 1])) start -= 1;
      while (end < lineContent.length && /[a-zA-Z0-9_.]/.test(lineContent[end])) end += 1;
      const token = lineContent.slice(start, end);
      if (!token) return null;

      const entry = API_ENTRY_MAP.get(token);
      if (!entry) return null;
      return {
        range: new monaco.Range(position.lineNumber, start + 1, position.lineNumber, end + 1),
        contents: [
          { value: `**${entry.name}** — *${entry.category}*` },
          { value: `\`\`\`orrnnscript\n${entry.signature}\n\`\`\`` },
          { value: entry.summary },
        ],
      };
    },
  });
}

export function syncOrrnnMonacoThemes(monaco: typeof MonacoNs): OrrnnMonacoThemeId {
  const darkPalette = resolveOrrnnPaletteFromCss(false);
  const lightPalette = resolveOrrnnPaletteFromCss(true);
  monaco.editor.defineTheme(ORRNN_MONACO_THEMES.dark, buildMonacoThemeData('vs-dark', darkPalette));
  monaco.editor.defineTheme(ORRNN_MONACO_THEMES.light, buildMonacoThemeData('vs', lightPalette));
  return detectTerminalLightTheme() ? ORRNN_MONACO_THEMES.light : ORRNN_MONACO_THEMES.dark;
}

export function mapDiagnosticsToMonacoMarkers(
  monaco: typeof MonacoNs,
  model: MonacoNs.editor.ITextModel,
  diagnostics: OrrnnDiagnostic[],
): MonacoNs.editor.IMarkerData[] {
  const lineCount = Math.max(1, model.getLineCount());
  return diagnostics.map((d) => {
    const startLineNumber = Math.max(1, Math.min(lineCount, d.line || 1));
    const maxCol = model.getLineMaxColumn(startLineNumber);
    const startColumn = Math.max(1, Math.min(maxCol, d.column || 1));
    const word = model.getWordAtPosition({ lineNumber: startLineNumber, column: startColumn });
    const endColumn = word ? word.endColumn : Math.min(maxCol, startColumn + 1);

    let severity = monaco.MarkerSeverity.Info;
    if (d.severity === 'error') severity = monaco.MarkerSeverity.Error;
    else if (d.severity === 'warning') severity = monaco.MarkerSeverity.Warning;

    return {
      severity,
      message: `${d.code}: ${d.message}`,
      code: d.code,
      source: 'orrnnscript',
      startLineNumber,
      startColumn,
      endLineNumber: startLineNumber,
      endColumn: Math.max(startColumn, endColumn),
    };
  });
}
