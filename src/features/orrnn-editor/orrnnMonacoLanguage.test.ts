/* Copyright (c) 2026 Orrnn */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('monaco-editor/editor/editor.worker?worker', () => ({
  default: class MockWorker {},
}));

import {
  ORRNN_LANGUAGE_ID,
  ORRNN_MONACO_CONSTANTS,
  ORRNN_MONACO_KEYWORDS,
  ORRNN_MONACO_THEMES,
  ORRNN_MONACO_TYPES,
  buildOrrnnMonarchTokensProvider,
  detectTerminalLightTheme,
  readOrrnnEditorCssFont,
  resolveOrrnnPaletteFromCss,
  syncOrrnnMonacoThemes,
} from './orrnnMonacoLanguage';

describe('OrrnnScript Monaco Language & Theme Configuration', () => {
  it('defines OrrnnScript language keywords, types, constants, and Monarch tokenizer rules', () => {
    expect(ORRNN_LANGUAGE_ID).toBe('orrnnscript');
    expect(ORRNN_MONACO_KEYWORDS).toContain('algo');
    expect(ORRNN_MONACO_KEYWORDS).toContain('indicator');
    expect(ORRNN_MONACO_KEYWORDS).toContain('strategy');
    expect(ORRNN_MONACO_KEYWORDS).toContain('let');
    expect(ORRNN_MONACO_TYPES).toEqual(
      expect.arrayContaining(['int', 'float', 'bool', 'string', 'color', 'array', 'void']),
    );
    expect(ORRNN_MONACO_CONSTANTS).toEqual(
      expect.arrayContaining(['true', 'false', 'na', 'null', 'close', 'equity']),
    );

    const monarch = buildOrrnnMonarchTokensProvider();
    expect(monarch.defaultToken).toBe('variable');
    expect(Array.isArray(monarch.tokenizer.root)).toBe(true);
    expect(Array.isArray(monarch.tokenizer.comment)).toBe(true);
    expect(Array.isArray(monarch.tokenizer.stringDouble)).toBe(true);
  });

  it('resolves exact near-black dark and light editor palettes and JetBrains Mono font', () => {
    const dark = resolveOrrnnPaletteFromCss(false);
    const light = resolveOrrnnPaletteFromCss(true);

    expect(dark.bg.toLowerCase()).toBe('#' + '09090b');
    expect(dark.fg.toLowerCase()).toBe('#' + 'e4e4e7');
    expect(dark.lineNum.toLowerCase()).toBe('#' + '71717a');
    expect(dark.activeLineNum.toLowerCase()).toBe('#' + 'd4d4d8');
    expect(dark.activeLineBg.toLowerCase()).toBe('#' + '18181b');
    expect(dark.selection.toLowerCase()).toBe('#' + '264f78');
    expect(dark.cursor.toLowerCase()).toBe('#' + 'ffffff');
    expect(dark.indentGuide.toLowerCase()).toBe('#' + '27272a');
    expect(dark.scrollbar.toLowerCase()).toBe('#' + '3f3f46');
    expect(dark.keyword.toLowerCase()).toBe('#' + 'c792ea');
    expect(dark.fn.toLowerCase()).toBe('#' + '82aaff');
    expect(dark.str.toLowerCase()).toBe('#' + '98c379');
    expect(dark.num.toLowerCase()).toBe('#' + 'e5c07b');
    expect(dark.param.toLowerCase()).toBe('#' + 'f07178');
    expect(dark.comment.toLowerCase()).toBe('#' + '71717a');
    expect(dark.operator.toLowerCase()).toBe('#' + 'abb2bf');
    expect(dark.type.toLowerCase()).toBe('#' + '56b6c2');
    expect(dark.error.toLowerCase()).toBe('#' + 'ef5350');

    expect(light.bg.toLowerCase()).toBe('#' + 'ffffff');
    expect(readOrrnnEditorCssFont()).toContain('JetBrains Mono');
  });

  it('detects terminal light/dark mode classes and defines both Monaco themes dynamically', () => {
    document.documentElement.classList.remove('rtx-skin-untitled-light', 'theme-light');
    expect(detectTerminalLightTheme()).toBe(false);

    const defined: Record<string, unknown> = {};
    const mockMonaco = {
      editor: {
        defineTheme(name: string, data: unknown) {
          defined[name] = data;
        },
      },
    } as unknown as Parameters<typeof syncOrrnnMonacoThemes>[0];

    expect(syncOrrnnMonacoThemes(mockMonaco)).toBe(ORRNN_MONACO_THEMES.dark);
    expect(defined[ORRNN_MONACO_THEMES.dark]).toBeTruthy();
    expect(defined[ORRNN_MONACO_THEMES.light]).toBeTruthy();

    document.documentElement.classList.add('rtx-skin-untitled-light');
    expect(detectTerminalLightTheme()).toBe(true);
    expect(syncOrrnnMonacoThemes(mockMonaco)).toBe(ORRNN_MONACO_THEMES.light);
    document.documentElement.classList.remove('rtx-skin-untitled-light');
  });

  it('contains zero literal hex, rgb/rgba, or @font-face rules inside new editor files (STEP-10)', () => {
    const root = resolve(process.cwd(), 'src/features/orrnn-editor');
    const files = ['orrnnMonacoLanguage.ts', 'OrrnnMonacoEditor.tsx'];
    const hexRegex = new RegExp(String.fromCharCode(35) + '[0-9a-fA-F]{3,8}\\b');
    const rgbRegex = /\brgba?\s*\(/i;
    const fontFaceRegex = /@font-face\b/i;

    for (const file of files) {
      const src = readFileSync(resolve(root, file), 'utf8');
      expect(src).not.toMatch(hexRegex);
      expect(src).not.toMatch(rgbRegex);
      expect(src).not.toMatch(fontFaceRegex);
    }
  });
});
