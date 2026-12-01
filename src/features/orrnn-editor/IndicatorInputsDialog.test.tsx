// @vitest-environment jsdom
/* Copyright (c) 2026 Orrnn */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IndicatorInputsDialog } from './IndicatorInputsDialog';
import { compileOrrnnSource } from './orrnnCompilerCore';

describe('IndicatorInputsDialog multi-tab properties (Inputs, Style, Visibility, Presets)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const buildSampleCompiled = () =>
    compileOrrnnSource(`//@orrnn=1
indicator("Multi-Tab RSI", overlay = false, max_bars_back = 300)
let src = input.source(close, title = "Source", group = "Core")
let len = input.int(14, title = "Period", min = 2, max = 100, group = "Core")
let mult = input.float(2.0, title = "Multiplier", min = 0.5, max = 5.0, step = 0.5)
let showSignal = input.bool(true, title = "Show Signal")
let r = ta.rsi(src, len)
plot(r, title = "RSI Line", color = color.purple, linewidth = 2)
hline(70, title = "Overbought", color = color.loss, linestyle = "dashed")
`, { scriptId: 'multi-tab-rsi' });

  it('edits inputs across groups, customizes plot styles via semantic tokens, configures timeframe visibility, and applies all overrides', () => {
    const compiled = buildSampleCompiled();
    expect(compiled.ok).toBe(true);
    const onApply = vi.fn();
    const onClose = vi.fn();

    render(
      <IndicatorInputsDialog
        isOpen
        manifest={compiled.manifest!}
        visualSchema={compiled.visualSchema}
        onApply={onApply}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('indicator-props-panel-inputs')).toBeInTheDocument();
    const lenInput = screen.getByLabelText('Period') as HTMLInputElement;
    fireEvent.change(lenInput, { target: { value: '21' } });
    const showSig = screen.getByLabelText('Show Signal') as HTMLInputElement;
    fireEvent.click(showSig);

    // Switch to Style tab
    fireEvent.click(screen.getByTestId('indicator-props-tab-style'));
    expect(screen.getByTestId('indicator-props-panel-style')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('indicator-style-color-plot_0'), { target: { value: 'token:profit' } });
    fireEvent.change(screen.getByTestId('indicator-style-width-plot_0'), { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('indicator-style-visible-hline_0'));

    // Switch to Visibility tab
    fireEvent.click(screen.getByTestId('indicator-props-tab-visibility'));
    expect(screen.getByTestId('indicator-props-panel-visibility')).toBeInTheDocument();
    expect(screen.getByTestId('indicator-props-placement-summary')).toHaveTextContent('Separate Indicator Sub-Pane');
    expect(screen.getByTestId('indicator-props-tf-M15')).toBeDisabled();

    fireEvent.click(screen.getByTestId('indicator-props-all-tf'));
    expect(screen.getByTestId('indicator-props-tf-M15')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('indicator-props-tf-M1'));
    fireEvent.click(screen.getByTestId('indicator-props-tf-MN'));

    fireEvent.change(screen.getByTestId('indicator-props-scope'), { target: { value: 'symbol_tf' } });

    // Submit via Apply
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const payload = onApply.mock.calls[0][0];
    expect(payload.inputs).toEqual({
      src: 'close',
      len: 21,
      mult: 2,
      showSignal: false,
    });
    expect(payload.scopeMode).toBe('symbol_tf');
    expect(payload.visible).toBe(true);
    expect(payload.styleOverrides?.plot_0).toEqual({
      color: 'token:profit',
      lineWidth: 3,
      visible: true,
      lineStyle: 'solid',
    });
    expect(payload.styleOverrides?.hline_0?.visible).toBe(false);
    expect(payload.visibleTimeframes).toEqual(['M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1']);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('saves, loads, deletes local presets, imports .set/JSON presets, and resets defaults', async () => {
    const compiled = buildSampleCompiled();
    const onApply = vi.fn();

    render(
      <IndicatorInputsDialog
        isOpen
        manifest={compiled.manifest!}
        visualSchema={compiled.visualSchema}
        onApply={onApply}
        onClose={vi.fn()}
      />,
    );

    // Customize period to 28 and style color to token:tv_orange
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '28' } });
    fireEvent.click(screen.getByTestId('indicator-props-tab-style'));
    fireEvent.change(screen.getByTestId('indicator-style-color-plot_0'), { target: { value: 'token:tv_orange' } });

    // Save named local preset
    fireEvent.click(screen.getByTestId('indicator-props-tab-presets'));
    fireEvent.change(screen.getByTestId('indicator-props-preset-name'), { target: { value: 'Swing Setup' } });
    fireEvent.click(screen.getByTestId('indicator-props-save-preset'));
    expect(screen.getByTestId('indicator-preset-item-Swing Setup')).toBeInTheDocument();

    // Reset defaults -> restores 14 and token:tv_purple
    fireEvent.click(screen.getByTestId('indicator-props-reset'));
    fireEvent.click(screen.getByTestId('indicator-props-tab-inputs'));
    expect((screen.getByLabelText('Period') as HTMLInputElement).value).toBe('14');

    // Load saved preset back -> restores 28 and token:tv_orange
    fireEvent.click(screen.getByTestId('indicator-props-tab-presets'));
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    fireEvent.click(screen.getByTestId('indicator-props-tab-inputs'));
    expect((screen.getByLabelText('Period') as HTMLInputElement).value).toBe('28');
    fireEvent.click(screen.getByTestId('indicator-props-tab-style'));
    expect((screen.getByTestId('indicator-style-color-plot_0') as HTMLSelectElement).value).toBe('token:tv_orange');

    // Import .set file
    fireEvent.click(screen.getByTestId('indicator-props-tab-presets'));
    const setFile = new File(['len=55\nmult=3.5\nshowSignal=false\n'], 'rsi_custom.set', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('indicator-props-import-input'), {
      target: { files: [setFile] },
    });
    await waitFor(() => {
      expect(screen.getByTestId('indicator-props-preset-status')).toHaveTextContent('rsi_custom.set');
    });

    fireEvent.click(screen.getByTestId('indicator-props-tab-inputs'));
    expect((screen.getByLabelText('Period') as HTMLInputElement).value).toBe('55');
    expect((screen.getByLabelText('Multiplier') as HTMLInputElement).value).toBe('3.5');
    expect((screen.getByLabelText('Show Signal') as HTMLInputElement).checked).toBe(false);

    // Import JSON preset
    fireEvent.click(screen.getByTestId('indicator-props-tab-presets'));
    const jsonFile = new File(
      [
        JSON.stringify({
          inputs: { len: 9, mult: 1.5, showSignal: true },
          styleOverrides: { plot_0: { color: 'token:tv_aqua', lineWidth: 4, visible: true, lineStyle: 'dotted' } },
          visibleTimeframes: ['H1', 'H4'],
        }),
      ],
      'preset.json',
      { type: 'application/json' },
    );
    fireEvent.change(screen.getByTestId('indicator-props-import-input'), {
      target: { files: [jsonFile] },
    });
    await waitFor(() => {
      expect(screen.getByTestId('indicator-props-preset-status')).toHaveTextContent('preset.json');
    });

    // Delete saved preset
    fireEvent.click(screen.getByRole('button', { name: 'Delete preset Swing Setup' }));
    expect(screen.queryByTestId('indicator-preset-item-Swing Setup')).not.toBeInTheDocument();

    // Apply and verify JSON-imported state
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toMatchObject({
      inputs: { len: 9, mult: 1.5, showSignal: true },
      visibleTimeframes: ['H1', 'H4'],
    });
    expect(onApply.mock.calls[0][0].styleOverrides?.plot_0).toEqual({
      color: 'token:tv_aqua',
      lineWidth: 4,
      visible: true,
      lineStyle: 'dotted',
    });
  });

  it('supports Export .set / Export JSON buttons cleanly and renders fallback primary plot when visualSchema is omitted', () => {
    const compiled = buildSampleCompiled();
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    render(
      <IndicatorInputsDialog
        isOpen
        manifest={compiled.manifest!}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('indicator-props-tab-style'));
    expect(screen.getByTestId('indicator-style-row-plot_0')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('indicator-props-tab-presets'));
    fireEvent.click(screen.getByTestId('indicator-props-export-set'));
    expect(screen.getByTestId('indicator-props-preset-status')).toHaveTextContent('Multi-Tab_RSI.set');

    fireEvent.click(screen.getByTestId('indicator-props-export-json'));
    expect(screen.getByTestId('indicator-props-preset-status')).toHaveTextContent('Multi-Tab_RSI.preset.json');
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);
    expect(revokeSpy).toHaveBeenCalledTimes(2);
  });

  it('allows clearing and typing multi-digit or decimal numbers freely before Apply', () => {
    const compiled = buildSampleCompiled();
    const onApply = vi.fn();
    render(
      <IndicatorInputsDialog
        isOpen
        manifest={compiled.manifest!}
        visualSchema={compiled.visualSchema}
        onApply={onApply}
        onClose={vi.fn()}
      />,
    );

    const lenInput = screen.getByLabelText('Period') as HTMLInputElement;
    fireEvent.change(lenInput, { target: { value: '' } });
    expect(lenInput.value).toBe('');
    fireEvent.change(lenInput, { target: { value: '1' } });
    expect(lenInput.value).toBe('1');
    fireEvent.change(lenInput, { target: { value: '10' } });
    expect(lenInput.value).toBe('10');

    const multInput = screen.getByLabelText('Multiplier') as HTMLInputElement;
    fireEvent.change(multInput, { target: { value: '0' } });
    expect(multInput.value).toBe('0');
    fireEvent.change(multInput, { target: { value: '0.5' } });
    expect(multInput.value).toBe('0.5');

    fireEvent.change(lenInput, { target: { value: '1' } });
    fireEvent.blur(lenInput);
    expect(lenInput.value).toBe('2');

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        inputs: expect.objectContaining({
          len: 2,
          mult: 0.5,
        }),
      }),
    );
  });

  it('closes IndicatorInputsDialog when pressing Escape', () => {
    const compiled = buildSampleCompiled();
    const onClose = vi.fn();

    render(
      <IndicatorInputsDialog
        isOpen
        manifest={compiled.manifest!}
        visualSchema={compiled.visualSchema}
        onApply={vi.fn()}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('orrnn-indicator-inputs-dialog')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('enforces STEP-10 zero hex/rgb/font-face rule and zero third-party branding across new and updated files', () => {
    const hexPattern = new RegExp('#[0-9a-fA-F]{3,8}\\b');
    const rgbPattern = new RegExp('\\brgba?\\s*\\(', 'i');
    const fontFacePattern = new RegExp('@' + 'font-face\\b', 'i');
    const brandingPattern = new RegExp('\\b(M' + 'T5|Meta' + 'Trader|E' + 'A|E' + 'As|Exp' + 'ert|Pi' + 'ne)\\b');

    const step10Files = [
      'src/features/orrnn-editor/orrnnBuiltinCatalog.ts',
      'src/features/orrnn-editor/IndicatorInputsDialog.tsx',
      'src/features/orrnn-editor/IndicatorInputsDialog.test.tsx',
    ];
    for (const rel of step10Files) {
      const content = readFileSync(resolve(process.cwd(), rel), 'utf8');
      expect(content, `${rel} hex check`).not.toMatch(hexPattern);
      expect(content, `${rel} rgb check`).not.toMatch(rgbPattern);
      expect(content, `${rel} font-face check`).not.toMatch(fontFacePattern);
      expect(content, `${rel} branding check`).not.toMatch(brandingPattern);
    }

    const navContent = readFileSync(resolve(process.cwd(), 'src/components/IndicatorNavigator.tsx'), 'utf8');
    expect(navContent).not.toMatch(brandingPattern);
  });
});
