// @vitest-environment jsdom

import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { IndicatorNavigator } from './IndicatorNavigator';
import type { IndicatorConfig } from '../features/trading-chart/model/indicatorSpecs';
import { isIndicatorSupported } from '../utils/indicatorSupport';

describe('IndicatorNavigator availability contract', () => {
  it('adds supported indicators and keeps unsupported entries non-interactive', () => {
    const onAddIndicator = vi.fn();
    render(
      <IndicatorNavigator
        isOpen
        onClose={vi.fn()}
        onAddIndicator={onAddIndicator}
      />,
    );

    const movingAverage = screen.getByText('Moving Average').closest('div[aria-disabled]');
    expect(movingAverage).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]);
    expect(onAddIndicator).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Moving Average',
      category: 'Trend',
    }));

    const ichimoku = screen.getByText('Ichimoku Cloud').closest('div[aria-disabled]');
    expect(ichimoku).toHaveAttribute('aria-disabled', 'true');
    fireEvent.doubleClick(ichimoku!);
    expect(onAddIndicator).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('button', { name: 'Unavailable' })[0]).toBeDisabled();
  });

  it('recognizes persisted unique IDs by their indicator prefix', () => {
    expect(isIndicatorSupported('macd-1700000000000')).toBe(true);
    expect(isIndicatorSupported('volume')).toBe(true);
    expect(isIndicatorSupported('ichimoku-1700000000000')).toBe(false);
  });

  it('preserves the Volume Enable action and its chart command payload', () => {
    const onAddIndicator = vi.fn();
    render(
      <IndicatorNavigator
        isOpen
        initialCategory="Volume"
        onClose={vi.fn()}
        onAddIndicator={onAddIndicator}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Enable' }));

    expect(onAddIndicator).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^volume-\d+$/),
      name: 'Volume',
      category: 'Volume',
      description: 'Trading volume bars',
      parameters: {},
    });
  });
});

describe('IndicatorNavigator browsing and keyboard interactions', () => {
  it('shows an empty state for a category and search intersection, then finds the indicator in All', () => {
    render(
      <IndicatorNavigator
        isOpen
        initialCategory="Trend"
        onClose={vi.fn()}
        onAddIndicator={vi.fn()}
      />,
    );

    const search = screen.getByRole('textbox', { name: 'Search indicators...' });
    fireEvent.change(search, { target: { value: 'RSI' } });

    expect(screen.getByRole('button', { name: 'Trend' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('No indicators found matching "RSI"');
    expect(screen.queryByRole('heading', { name: 'RSI' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));

    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Trend' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'RSI' })).toBeInTheDocument();
  });

  it('names the modal and close control, and handles Escape without sending it to the terminal', () => {
    const onClose = vi.fn();
    const onTerminalKeyDown = vi.fn();
    render(
      <div onKeyDown={onTerminalKeyDown}>
        <IndicatorNavigator isOpen onClose={onClose} onAddIndicator={vi.fn()} />
      </div>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Indicators' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    expect(fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onTerminalKeyDown).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('keeps forward and reverse Tab navigation inside the modal, skipping unavailable actions', async () => {
    const user = userEvent.setup();
    render(<IndicatorNavigator isOpen onClose={vi.fn()} onAddIndicator={vi.fn()} />);

    const close = screen.getByRole('button', { name: 'Close' });
    const lastAvailableAction = screen.getByRole('button', { name: 'Enable' });
    close.focus();
    expect(close).toHaveFocus();

    await user.tab({ shift: true });
    expect(lastAvailableAction).toHaveFocus();

    await user.tab();
    expect(close).toHaveFocus();

    await user.tab();
    expect(screen.getByRole('textbox', { name: 'Search indicators...' })).toHaveFocus();
  });

  it('focuses search on opening and restores focus to the opener when isOpen becomes false', () => {
    const onClose = vi.fn();
    const onAddIndicator = vi.fn();
    const contents = (isOpen: boolean) => (
      <>
        <button type="button">Open indicators</button>
        <IndicatorNavigator isOpen={isOpen} onClose={onClose} onAddIndicator={onAddIndicator} />
      </>
    );
    const { rerender } = render(contents(false));
    const opener = screen.getByRole('button', { name: 'Open indicators' });
    opener.focus();

    rerender(contents(true));
    expect(screen.getByRole('textbox', { name: 'Search indicators...' })).toHaveFocus();

    rerender(contents(false));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();

    rerender(contents(true));
    expect(screen.getByRole('textbox', { name: 'Search indicators...' })).toHaveFocus();
  });
});

describe('IndicatorNavigator active indicators and properties modal', () => {
  const sampleIndicators: IndicatorConfig[] = [
    {
      id: 'sma-1',
      name: 'Moving Average',
      type: 'sma',
      parameters: { period: 20 },
      visible: true,
      color: '#2196f3',
      lineWidth: 2,
      lineStyle: 'solid',
      appliedPrice: 'close',
      window: 'overlay',
    },
    {
      id: 'rsi-1',
      name: 'RSI',
      type: 'rsi',
      parameters: { period: 14 },
      visible: false,
      color: '#ff9800',
      lineWidth: 2,
      lineStyle: 'dashed',
      appliedPrice: 'hlc3',
      window: 'separate',
    },
  ];

  it('renders active indicators and fires Properties, Show/Hide, Delete, and Delete All callbacks', () => {
    const onToggleIndicator = vi.fn();
    const onRemoveIndicator = vi.fn();
    const onClearAllIndicators = vi.fn();

    render(
      <IndicatorNavigator
        isOpen
        onClose={vi.fn()}
        onAddIndicator={vi.fn()}
        activeIndicators={sampleIndicators}
        onToggleIndicator={onToggleIndicator}
        onRemoveIndicator={onRemoveIndicator}
        onClearAllIndicators={onClearAllIndicators}
      />,
    );

    const activeSection = screen.getByRole('region', { name: 'Active Indicators' });
    expect(within(activeSection).getByText('Moving Average (20)')).toBeInTheDocument();
    expect(within(activeSection).getByText('RSI (14)')).toBeInTheDocument();

    const smaRow = within(activeSection).getByText('Moving Average (20)').closest('.rtx-indicator-active-row') as HTMLElement;
    const rsiRow = within(activeSection).getByText('RSI (14)').closest('.rtx-indicator-active-row') as HTMLElement;

    fireEvent.click(within(smaRow).getByRole('button', { name: 'Hide' }));
    expect(onToggleIndicator).toHaveBeenCalledWith('sma-1');

    fireEvent.click(within(rsiRow).getByRole('button', { name: 'Show' }));
    expect(onToggleIndicator).toHaveBeenCalledWith('rsi-1');

    fireEvent.click(within(smaRow).getByRole('button', { name: 'Delete' }));
    expect(onRemoveIndicator).toHaveBeenCalledWith('sma-1');

    fireEvent.click(within(activeSection).getByRole('button', { name: 'Delete All' }));
    expect(onClearAllIndicators).toHaveBeenCalledOnce();
  });

  it('edits MACD parameters, appliedPrice, and line style via Indicator Properties', () => {
    const onUpdateIndicator = vi.fn();
    const macd: IndicatorConfig = {
      id: 'macd-1',
      name: 'MACD',
      type: 'macd',
      parameters: { fast: 12, slow: 26, signal: 9 },
      visible: true,
      color: '#4caf50',
      lineWidth: 2,
      lineStyle: 'solid',
      appliedPrice: 'close',
      window: 'separate',
    };

    render(
      <IndicatorNavigator
        isOpen
        onClose={vi.fn()}
        onAddIndicator={vi.fn()}
        activeIndicators={[macd]}
        onUpdateIndicator={onUpdateIndicator}
      />,
    );

    const activeSection = screen.getByRole('region', { name: 'Active Indicators' });
    fireEvent.click(within(activeSection).getByRole('button', { name: 'Properties' }));

    expect(screen.getByRole('dialog', { name: 'Indicator Properties' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Fast EMA'), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Slow EMA'), { target: { value: '21' } });
    fireEvent.change(screen.getByLabelText('Signal SMA'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Applied Price'), { target: { value: 'hl2' } });
    fireEvent.change(screen.getByLabelText('Color'), { target: { value: '#ff0000' } });
    fireEvent.change(screen.getByLabelText('Line Width'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Line Style'), { target: { value: 'dashed' } });

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onUpdateIndicator).toHaveBeenCalledExactlyOnceWith('macd-1', {
      parameters: { fast: 8, slow: 21, signal: 5 },
      appliedPrice: 'hl2',
      color: '#ff0000',
      lineWidth: 3,
      lineStyle: 'dashed',
    });

    // Returns to Indicators list after Apply when opened from the Active Indicators list
    expect(screen.getByRole('dialog', { name: 'Indicators' })).toBeInTheDocument();
  });

  it('edits Bollinger Bands stdDev + band colors, supports Reset, and closes when opened directly via editIndicatorId', () => {
    const onUpdateIndicator = vi.fn();
    const onClose = vi.fn();
    const bb: IndicatorConfig = {
      id: 'bb-1',
      name: 'Bollinger Bands',
      type: 'bb',
      parameters: { period: 30, stdDev: 2.5 },
      visible: true,
      color: '#111111',
      upperColor: '#222222',
      lowerColor: '#333333',
      lineWidth: 3,
      lineStyle: 'dotted',
      appliedPrice: 'high',
      window: 'overlay',
    };

    render(
      <IndicatorNavigator
        isOpen
        onClose={onClose}
        onAddIndicator={vi.fn()}
        activeIndicators={[bb]}
        editIndicatorId="bb-1"
        onUpdateIndicator={onUpdateIndicator}
      />,
    );

    expect(screen.getByRole('dialog', { name: 'Indicator Properties' })).toBeInTheDocument();
    expect(screen.getByLabelText('Upper Band Color')).toHaveValue('#222222');
    expect(screen.getByLabelText('Lower Band Color')).toHaveValue('#333333');

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByLabelText('Period')).toHaveValue(20);
    expect(screen.getByLabelText('Deviations')).toHaveValue(2);
    expect(screen.getByLabelText('Upper Band Color')).toHaveValue('#e91e63');

    fireEvent.change(screen.getByLabelText('Deviations'), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onUpdateIndicator).toHaveBeenCalledExactlyOnceWith('bb-1', {
      parameters: { period: 20, stdDev: 1.5 },
      appliedPrice: 'close',
      color: '#e91e63',
      upperColor: '#e91e63',
      lowerColor: '#e91e63',
      lineWidth: 2,
      lineStyle: 'solid',
    });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
