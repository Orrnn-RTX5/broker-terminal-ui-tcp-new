/* Copyright (c) 2026 Orrnn */

import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  StrategyPropertiesDialog,
  formatStrategySetFile,
  type StrategyManifestLike,
  type StrategyPropertiesResult,
} from './StrategyPropertiesDialog';

function createFullManifest(): StrategyManifestLike {
  return {
    id: 'ea-scalper-pro',
    title: 'Scalper Pro Algo',
    version: '2.1.0',
    author_id: 'rtx-author',
    engine_kind: 'orrnn-vm-v1',
    mode: 'algo',
    overlay: true,
    separate_pane: false,
    inputs: [
      {
        id: 'magic',
        title: 'Magic Number',
        type: 'int',
        defval: 1001,
        min: 1,
        max: 99999,
        step: 1,
        optimizable: false,
        tooltip: 'Unique order identifier for this instance',
      },
      {
        id: 'lotSize',
        title: 'Lot Size',
        type: 'float',
        defval: 0.01,
        min: 0.0001,
        max: 100,
        step: 0.0001,
        optimizable: true,
        group: 'Risk Management',
        unit: 'lots',
        tooltip: 'Position volume in standard lots',
      },
      {
        id: 'slDistance',
        title: 'Stop Distance',
        type: 'float',
        defval: 0.002,
        min: 0.00001,
        max: 1,
        step: 0.00005,
        optimizable: true,
        group: 'Risk Management',
        unit: 'pips',
      },
      {
        id: 'enableTrail',
        title: 'Enable Trailing Stop',
        type: 'bool',
        defval: true,
        optimizable: false,
        group: 'Risk Management',
      },
      {
        id: 'maMethod',
        title: 'MA Method',
        type: 'enum',
        defval: 'EMA',
        options: ['SMA', 'EMA', 'WMA'],
        optimizable: false,
      },
      {
        id: 'commentTag',
        title: 'Order Comment',
        type: 'string',
        defval: 'RTX-Scalp',
        optimizable: false,
      },
      {
        id: 'lineColor',
        title: 'Signal Color',
        type: 'color',
        defval: '#22aaee',
        optimizable: false,
      },
      {
        id: 'tokenColor',
        title: 'Theme Color',
        type: 'color',
        defval: 'token:profit',
        optimizable: false,
      },
      {
        id: 'hedgeSymbol',
        title: 'Hedge Symbol',
        type: 'symbol',
        defval: 'EURUSD',
        optimizable: false,
      },
      {
        id: 'htf',
        title: 'Higher Timeframe',
        type: 'timeframe',
        defval: 'H1',
        optimizable: false,
      },
      {
        id: 'priceSource',
        title: 'Price Source',
        type: 'source',
        defval: 'close',
        optimizable: false,
      },
    ],
    required_symbols: ['EURUSD'],
    required_tfs: ['M15'],
    max_bars_back: 500,
    permissions: {
      place_orders: true,
      modify_orders: true,
      simulated_orders: false,
      read_account: true,
      request_history: true,
      emit_alerts: true,
      gpu_compute: false,
    },
    gas_limit_per_bar: 500_000,
    max_heap_bytes: 4 * 1024 * 1024,
  };
}

describe('StrategyPropertiesDialog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders title <Title> (<SYMBOL>,<TF>), defaults to Inputs tab, and switches between Common, Inputs, and Visualization tabs', () => {
    const manifest = createFullManifest();
    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="attach"
        showExecutionTargetSelector
        openPositionsCount={2}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('strategy-props-title')).toHaveTextContent('Algo Properties — Scalper Pro Algo (EURUSD,M15)');
    expect(screen.getByTestId('strategy-props-panel-inputs')).toBeInTheDocument();

    // Switch to Common tab
    fireEvent.click(screen.getByTestId('strategy-props-tab-common'));
    expect(screen.getByTestId('strategy-props-panel-common')).toBeInTheDocument();
    expect(screen.getByTestId('strategy-props-allow-algo')).toBeChecked();
    expect(screen.getByText('Local · Chart')).toBeInTheDocument();
    expect(screen.getByText('Server · 24/7')).toBeInTheDocument();
    expect(screen.getByTestId('strategy-props-open-positions-warning')).toHaveTextContent(
      '2 open position(s) on EURUSD will remain open',
    );

    // Switch to Visualization tab
    fireEvent.click(screen.getByTestId('strategy-props-tab-visualization'));
    expect(screen.getByTestId('strategy-props-panel-visualization')).toBeInTheDocument();
    expect(screen.getByTestId('strategy-props-visible')).toBeChecked();
    expect(screen.getByTestId('strategy-props-all-tf')).toBeChecked();
    expect(screen.getByTestId('strategy-props-tf-M15')).toBeDisabled();
  });

  it('uses scriptName fallback when manifest.title is empty', () => {
    const manifest = { ...createFullManifest(), title: '' };
    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        scriptName="Fallback Grid Bot"
        symbol="XAUUSD"
        timeframe="H1"
        mode="edit"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('strategy-props-title')).toHaveTextContent('Fallback Grid Bot (XAUUSD,H1)');
  });

  it('supports all 9 input types including 5-decimal Forex float precision without snapping', () => {
    const manifest = createFullManifest();
    const onConfirm = vi.fn();
    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="attach"
        availableSymbols={['EURUSD', 'GBPUSD', 'USDJPY']}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    // int
    const magicInput = screen.getByTestId('input-control-magic') as HTMLInputElement;
    fireEvent.change(magicInput, { target: { value: '2048' } });
    expect(magicInput.value).toBe('2048');

    // float with exact 5-decimal trailing zeros preserved
    const lotInput = screen.getByTestId('input-control-lotSize') as HTMLInputElement;
    fireEvent.change(lotInput, { target: { value: '0.00200' } });
    expect(lotInput.value).toBe('0.00200');

    const slInput = screen.getByTestId('input-control-slDistance') as HTMLInputElement;
    fireEvent.change(slInput, { target: { value: '0.00020' } });
    expect(slInput.value).toBe('0.00020');

    // bool
    const trailSelect = screen.getByTestId('input-control-enableTrail') as HTMLSelectElement;
    fireEvent.change(trailSelect, { target: { value: 'false' } });
    expect(trailSelect.value).toBe('false');

    // enum
    const maSelect = screen.getByTestId('input-control-maMethod') as HTMLSelectElement;
    fireEvent.change(maSelect, { target: { value: 'WMA' } });
    expect(maSelect.value).toBe('WMA');

    // string
    const commentInput = screen.getByTestId('input-control-commentTag') as HTMLInputElement;
    fireEvent.change(commentInput, { target: { value: 'London-Session' } });
    expect(commentInput.value).toBe('London-Session');

    // color (hex picker + text input)
    expect(screen.getByTestId('input-color-picker-lineColor')).toBeInTheDocument();
    const colorInput = screen.getByTestId('input-control-lineColor') as HTMLInputElement;
    fireEvent.change(colorInput, { target: { value: '#11cc88' } });
    expect(colorInput.value).toBe('#11cc88');

    // color (token without hex picker)
    expect(screen.queryByTestId('input-color-picker-tokenColor')).not.toBeInTheDocument();
    const tokenColorInput = screen.getByTestId('input-control-tokenColor') as HTMLInputElement;
    fireEvent.change(tokenColorInput, { target: { value: 'token:info' } });
    expect(tokenColorInput.value).toBe('token:info');

    // symbol
    const symInput = screen.getByTestId('input-control-hedgeSymbol') as HTMLInputElement;
    fireEvent.change(symInput, { target: { value: 'GBPUSD' } });
    expect(symInput.value).toBe('GBPUSD');

    // timeframe
    const tfSelect = screen.getByTestId('input-control-htf') as HTMLSelectElement;
    fireEvent.change(tfSelect, { target: { value: 'H4' } });
    expect(tfSelect.value).toBe('H4');

    // source
    const srcSelect = screen.getByTestId('input-control-priceSource') as HTMLSelectElement;
    fireEvent.change(srcSelect, { target: { value: 'hlc3' } });
    expect(srcSelect.value).toBe('hlc3');

    // Confirm and verify emitted payload
    fireEvent.click(screen.getByTestId('strategy-props-ok'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const result: StrategyPropertiesResult = onConfirm.mock.calls[0][0];
    expect(result.inputs).toEqual({
      magic: 2048,
      lotSize: 0.002,
      slDistance: 0.0002,
      enableTrail: false,
      maMethod: 'WMA',
      commentTag: 'London-Session',
      lineColor: '#11cc88',
      tokenColor: 'token:info',
      hedgeSymbol: 'GBPUSD',
      htf: 'H4',
      priceSource: 'hlc3',
    });
    expect(result.allowLiveTrading).toBe(true);
    expect(result.visible).toBe(true);
    expect(result.allowedTimeframes).toEqual([]);
    expect(result.executionTarget).toBe('local');
  });

  it('validates min/max bounds and blocks OK until fixed', () => {
    const manifest = createFullManifest();
    const onConfirm = vi.fn();
    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="attach"
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    const okBtn = screen.getByTestId('strategy-props-ok');
    expect(okBtn).not.toBeDisabled();

    // Exceed max on int input
    const magicInput = screen.getByTestId('input-control-magic');
    fireEvent.change(magicInput, { target: { value: '150000' } });
    expect(screen.getByTestId('input-error-magic')).toHaveTextContent('Max 99999');
    expect(okBtn).toBeDisabled();

    // Below min on float input
    const lotInput = screen.getByTestId('input-control-lotSize');
    fireEvent.change(lotInput, { target: { value: '0.00001' } });
    expect(screen.getByTestId('input-error-lotSize')).toHaveTextContent('Min 0.0001');
    expect(okBtn).toBeDisabled();

    // Fix both values
    fireEvent.change(magicInput, { target: { value: '500' } });
    fireEvent.change(lotInput, { target: { value: '0.05000' } });
    expect(screen.queryByTestId('input-error-magic')).not.toBeInTheDocument();
    expect(screen.queryByTestId('input-error-lotSize')).not.toBeInTheDocument();
    expect(okBtn).not.toBeDisabled();

    fireEvent.click(okBtn);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].inputs.magic).toBe(500);
    expect(onConfirm.mock.calls[0][0].inputs.lotSize).toBe(0.05);
  });

  it('renders collapsible group sections, tooltips, and units', () => {
    const manifest = createFullManifest();
    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="attach"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const groupToggle = screen.getByTestId('input-group-toggle-Risk Management');
    expect(groupToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('input-row-lotSize')).toBeInTheDocument();
    expect(screen.getByTestId('input-unit-lotSize')).toHaveTextContent('lots');
    expect(screen.getByTestId('input-unit-slDistance')).toHaveTextContent('pips');
    expect(screen.getByTestId('input-tooltip-magic')).toHaveAttribute(
      'title',
      'Unique order identifier for this instance',
    );
    expect(screen.getByTestId('input-tooltip-lotSize')).toHaveAttribute(
      'title',
      'Position volume in standard lots',
    );

    // Collapse group
    fireEvent.click(groupToggle);
    expect(groupToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('input-row-lotSize')).not.toBeInTheDocument();
    expect(screen.queryByTestId('input-row-enableTrail')).not.toBeInTheDocument();
    // Ungrouped rows remain visible
    expect(screen.getByTestId('input-row-magic')).toBeInTheDocument();

    // Expand again
    fireEvent.click(groupToggle);
    expect(groupToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('input-row-lotSize')).toBeInTheDocument();
  });

  it('resets modified inputs back to manifest defaults and clears errors', () => {
    const manifest = createFullManifest();
    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="edit"
        initialValues={{ magic: 7777, lotSize: 0.25 }}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const magicInput = screen.getByTestId('input-control-magic') as HTMLInputElement;
    const lotInput = screen.getByTestId('input-control-lotSize') as HTMLInputElement;
    expect(magicInput.value).toBe('7777');
    expect(lotInput.value).toBe('0.25');

    // Trigger invalid state
    fireEvent.change(magicInput, { target: { value: '-5' } });
    expect(screen.getByTestId('strategy-props-ok')).toBeDisabled();

    // Click Reset
    fireEvent.click(screen.getByTestId('strategy-props-reset'));
    expect(magicInput.value).toBe('1001');
    expect(lotInput.value).toBe('0.01');
    expect(screen.getByTestId('strategy-props-ok')).not.toBeDisabled();
  });

  it('loads .set file parameters and saves formatted .set output', async () => {
    const manifest = createFullManifest();
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-set');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="attach"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Load a .set file
    const setContent = [
      '; RTX5 Strategy Parameters',
      'magic=4242',
      'lotSize=0.00200||0.001||0.001||0.1||Y',
      'enableTrail=false',
      'maMethod=SMA',
      'unknownKey=999',
    ].join('\n');
    const file = new File([setContent], 'scalper.set', { type: 'text/plain' });
    const fileInput = screen.getByTestId('strategy-props-file-input');
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect((screen.getByTestId('input-control-magic') as HTMLInputElement).value).toBe('4242');
    });
    expect((screen.getByTestId('input-control-lotSize') as HTMLInputElement).value).toBe('0.00200');
    expect((screen.getByTestId('input-control-enableTrail') as HTMLSelectElement).value).toBe('false');
    expect((screen.getByTestId('input-control-maMethod') as HTMLSelectElement).value).toBe('SMA');
    expect(screen.getByTestId('strategy-props-status')).toHaveTextContent(
      'Loaded 4 parameter(s) from scalper.set (1 unrecognized skipped).',
    );

    // Save .set file
    fireEvent.click(screen.getByTestId('strategy-props-save-set'));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-set');
    expect(screen.getByTestId('strategy-props-status')).toHaveTextContent(
      'Saved 11 parameter(s) to Scalper_Pro_Algo_EURUSD.set.',
    );

    // Verify helper produces valid .set content
    const formatted = formatStrategySetFile(
      manifest.inputs,
      { magic: 4242, lotSize: 0.002, enableTrail: false, maMethod: 'SMA' },
      { lotSize: '0.00200' },
      { title: 'Scalper Pro Algo', symbol: 'EURUSD', timeframe: 'M15' },
    );
    expect(formatted).toContain('; RTX5 Strategy Parameters');
    expect(formatted).toContain('magic=4242');
    expect(formatted).toContain('lotSize=0.00200');
    expect(formatted).toContain('enableTrail=false');
    expect(formatted).toContain('maMethod=SMA');
  });

  it('emits updated Common and Visualization settings on OK', () => {
    const manifest = createFullManifest();
    const onConfirm = vi.fn();
    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="attach"
        showExecutionTargetSelector
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    );

    // Update Common tab settings
    fireEvent.click(screen.getByTestId('strategy-props-tab-common'));
    fireEvent.click(screen.getByTestId('strategy-props-allow-algo'));
    fireEvent.click(screen.getByTestId('strategy-props-target-server'));

    // Update Visualization tab settings
    fireEvent.click(screen.getByTestId('strategy-props-tab-visualization'));
    fireEvent.click(screen.getByTestId('strategy-props-visible'));
    fireEvent.click(screen.getByTestId('strategy-props-all-tf'));
    // Uncheck M1 and MN so specific subset is emitted
    fireEvent.click(screen.getByTestId('strategy-props-tf-M1'));
    fireEvent.click(screen.getByTestId('strategy-props-tf-MN'));

    fireEvent.click(screen.getByTestId('strategy-props-ok'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const result: StrategyPropertiesResult = onConfirm.mock.calls[0][0];
    expect(result.allowLiveTrading).toBe(false);
    expect(result.executionTarget).toBe('server');
    expect(result.visible).toBe(false);
    expect(result.allowedTimeframes).toEqual(['M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1']);
  });

  it('renders ZERO third-party branding strings (no MT5 or MetaTrader anywhere across all tabs)', () => {
    const manifest = createFullManifest();
    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="attach"
        showExecutionTargetSelector
        openPositionsCount={1}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const dialog = screen.getByTestId('strategy-properties-dialog');
    const forbidden = /MT5|MetaTrader/i;

    // Inputs tab
    expect(dialog.textContent).not.toMatch(forbidden);

    // Common tab
    fireEvent.click(screen.getByTestId('strategy-props-tab-common'));
    expect(dialog.textContent).not.toMatch(forbidden);

    // Visualization tab
    fireEvent.click(screen.getByTestId('strategy-props-tab-visualization'));
    expect(dialog.textContent).not.toMatch(forbidden);
  });

  it('uses RTX5 Algo naming: heading reads "Algo Properties" and no MT5 / MetaTrader / EA / Expert text on any tab', () => {
    const manifest = createFullManifest();
    render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="attach"
        showExecutionTargetSelector
        openPositionsCount={1}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const dialog = screen.getByTestId('strategy-properties-dialog');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Algo Properties');
    expect(screen.getByTestId('strategy-props-title')).toHaveTextContent('Algo Properties');

    const forbidden = /MT5|MetaTrader|\bEAs?\b|Expert/;
    const collectText = () =>
      [
        dialog.textContent ?? '',
        ...Array.from(dialog.querySelectorAll('[aria-label],[title],[placeholder]')).flatMap((el) => [
          el.getAttribute('aria-label') ?? '',
          el.getAttribute('title') ?? '',
          el.getAttribute('placeholder') ?? '',
        ]),
      ].join('\n');

    for (const tab of ['inputs', 'common', 'visualization'] as const) {
      fireEvent.click(screen.getByTestId(`strategy-props-tab-${tab}`));
      expect(collectText()).not.toMatch(forbidden);
    }
  });

  it('applies distinct per-symbol .set presets cleanly to the same compiled manifest without recompilation', async () => {
    const manifest = createFullManifest();
    const onConfirmXau = vi.fn();
    const onConfirmEur = vi.fn();

    const { rerender } = render(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="XAUUSD"
        timeframe="M15"
        mode="attach"
        onConfirm={onConfirmXau}
        onClose={vi.fn()}
      />,
    );

    const xauPreset = new File(['magic=44101\nlotSize=0.15\n'], 'yoforex_xau.set', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('strategy-props-file-input'), { target: { files: [xauPreset] } });
    await waitFor(() => {
      expect((screen.getByTestId('input-control-magic') as HTMLInputElement).value).toBe('44101');
    });
    fireEvent.click(screen.getByTestId('strategy-props-ok'));
    expect(onConfirmXau).toHaveBeenCalledWith(
      expect.objectContaining({
        inputs: expect.objectContaining({ magic: 44101, lotSize: 0.15 }),
      }),
    );

    rerender(
      <StrategyPropertiesDialog
        isOpen
        manifest={manifest}
        symbol="EURUSD"
        timeframe="M15"
        mode="attach"
        onConfirm={onConfirmEur}
        onClose={vi.fn()}
      />,
    );

    const eurPreset = new File(['magic=44202\nlotSize=0.02\n'], 'yoforex_eur.set', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('strategy-props-file-input'), { target: { files: [eurPreset] } });
    await waitFor(() => {
      expect((screen.getByTestId('input-control-magic') as HTMLInputElement).value).toBe('44202');
    });
    fireEvent.click(screen.getByTestId('strategy-props-ok'));
    expect(onConfirmEur).toHaveBeenCalledWith(
      expect.objectContaining({
        inputs: expect.objectContaining({ magic: 44202, lotSize: 0.02 }),
      }),
    );
  });
});
