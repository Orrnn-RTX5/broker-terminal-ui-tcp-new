/* Copyright (c) 2026 Orrnn */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { OrrnnEditorPanel } from './OrrnnEditorPanel';
import { syntaxTokenClassName, tokenizeOrrnnLines } from './orrnnSyntaxHighlight';
import { compileOrrnnSource } from './orrnnCompilerCore';
import type { OrrnnCompilerService } from './orrnnCompilerService';

describe('OrrnnScript Syntax Highlighting & Unified IDE Toolbar', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it('tokenizes keywords, namespaces, functions, named params, strings, numbers, and comments verbatim', () => {
    const sample = [
      '//@orrnn=1',
      'indicator("Orrnn EMA Cross", overlay = true)',
      '/* block comment */',
      'let fastLen = input.int(9, title = "Fast EMA")',
      'let fast = ta.ema(close, fastLen)',
      'plot(fast, title = "Fast", color = color.profit)',
    ].join('\n');

    const lines = tokenizeOrrnnLines(sample);
    expect(lines).toHaveLength(6);

    // Every character must be preserved verbatim so overlay and textarea never drift
    const reconstructed = lines
      .map((lineTokens) => lineTokens.map((tk) => tk.text).join(''))
      .join('\n');
    expect(reconstructed).toBe(sample);

    expect(lines[0]).toEqual([{ kind: 'comment', text: '//@orrnn=1' }]);
    expect(lines[1].some((t) => t.kind === 'keyword' && t.text === 'indicator')).toBe(true);
    expect(lines[1].some((t) => t.kind === 'string' && t.text === '"Orrnn EMA Cross"')).toBe(true);
    expect(lines[1].some((t) => t.kind === 'param' && t.text === 'overlay')).toBe(true);
    expect(lines[1].some((t) => t.kind === 'number' && t.text === 'true')).toBe(true);
    expect(lines[2]).toEqual([{ kind: 'comment', text: '/* block comment */' }]);
    expect(lines[3].some((t) => t.kind === 'keyword' && t.text === 'let')).toBe(true);
    expect(lines[3].some((t) => t.kind === 'namespace' && t.text === 'input')).toBe(true);
    expect(lines[3].some((t) => t.kind === 'function' && t.text === 'int')).toBe(true);
    expect(lines[3].some((t) => t.kind === 'number' && t.text === '9')).toBe(true);
    expect(lines[3].some((t) => t.kind === 'param' && t.text === 'title')).toBe(true);
    expect(lines[5].some((t) => t.kind === 'namespace' && t.text === 'color')).toBe(true);

    expect(syntaxTokenClassName('keyword')).toBe('orrnn-tok-keyword');
    expect(syntaxTokenClassName('namespace')).toBe('orrnn-tok-namespace');
    expect(syntaxTokenClassName('function')).toBe('orrnn-tok-function');
    expect(syntaxTokenClassName('param')).toBe('orrnn-tok-param');
  });

  it('renders unified toolbar (+ New dropdown, ⋯ overflow, Add to Chart) and toggles BOT/IND context', async () => {
    const compilerSvc = {
      compile: async (src: string, opts?: { scriptId?: string }) => compileOrrnnSource(src, opts),
    } as unknown as OrrnnCompilerService;

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        React.createElement(OrrnnEditorPanel, {
          compilerService: compilerSvc,
          symbol: 'EURUSD',
          timeframe: 'M1',
        }),
      );
    });

    // Indicator mode by default: IND badge shown, unified Add to Chart present, Deploy 24/7 hidden
    expect(container.textContent).toContain('IND');
    expect(container.querySelector('[data-testid="orrnn-add-to-chart-btn"]')?.textContent).toContain('Add to Chart');
    expect(container.querySelector('[data-testid="orrnn-deploy-bot-btn"]')).toBeNull();
    // Old redundant toolbar buttons must not exist
    expect(container.textContent).not.toContain('Apply to Chart');
    expect(container.textContent).not.toContain('Run Local (Chart)');
    // Data folder is tucked inside ⋯ menu until opened
    expect(container.querySelector('[data-testid="orrnn-data-folder-btn"]')).toBeNull();

    // Syntax tokens are rendered into the code surface overlay
    expect(container.querySelectorAll('.orrnn-tok-keyword').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.orrnn-tok-namespace').length).toBeGreaterThan(0);

    // Open ⋯ overflow menu -> reveals Open Data Folder
    const moreBtn = container.querySelector('[data-testid="orrnn-more-menu-btn"]') as HTMLButtonElement;
    await act(async () => {
      moreBtn.click();
    });
    expect(container.querySelector('[data-testid="orrnn-data-folder-btn"]')).toBeTruthy();

    // Open + New dropdown and create a Trading Bot -> switches to BOT badge and reveals Deploy 24/7
    const newMenuBtn = container.querySelector('[data-testid="orrnn-new-menu-btn"]') as HTMLButtonElement;
    await act(async () => {
      newMenuBtn.click();
    });
    const newBotBtn = container.querySelector('[data-testid="orrnn-new-bot-btn"]') as HTMLButtonElement;
    await act(async () => {
      newBotBtn.click();
    });

    expect(container.textContent).toContain('BOT');
    expect(container.querySelector('[data-testid="orrnn-deploy-bot-btn"]')).toBeTruthy();
    expect(container.textContent).toContain('Explorer');
    expect(container.textContent).toContain('Bots (Algos)');
    expect(container.textContent).toContain('Indicators');
    expect(container.querySelector('[role="tablist"]')).toBeTruthy();
    expect(container.textContent).toContain('Problems');
    expect(container.textContent).toContain('Output');
    expect(container.querySelector('[data-testid="orrnn-ide-status-bar"]')?.textContent).toContain('Ln 1, Col 1');
  });

  it('prevents global textarea surface and typography rules from hiding syntax colors', () => {
    const readCss = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');
    const themeCss = readCss('src/styles/theme.css');
    const appTypographyCss = readCss('src/styles/app-typography.css');
    const mt5SurfacesCss = readCss('src/styles/mt5-toolbox-surfaces.css');
    const surfaceFinishCss = readCss('src/styles/surface-finish.css');
    const enterpriseLightCss = readCss('src/styles/enterprise-light.css');
    const legacyLightCss = readCss('src/styles/legacy-light-overrides.css');

    expect(themeCss).toContain('textarea:not(.orrnn-code-textarea)');
    expect(themeCss).toContain('html:root body textarea.orrnn-code-textarea');
    expect(themeCss).toContain('--orrnn-ide-bg:');
    expect(appTypographyCss).toContain('.orrnn-code-surface, .orrnn-code-surface *');
    expect(mt5SurfacesCss).toContain('textarea:not(.orrnn-code-textarea)');
    expect(mt5SurfacesCss).toContain(':not(.orrnn-editor-shell)');
    expect(surfaceFinishCss).toContain('textarea:not(.orrnn-code-textarea)');
    expect(enterpriseLightCss).toContain('textarea:not(.orrnn-code-textarea)');
    expect(legacyLightCss).toContain('textarea:not(.orrnn-code-textarea)');
  });
});
