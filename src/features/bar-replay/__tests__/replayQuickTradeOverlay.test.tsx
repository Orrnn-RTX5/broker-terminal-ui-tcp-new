import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import { useReplayStore } from '../useReplayStore';
import { ReplayQuickTradeOverlay } from '../components/ReplayQuickTradeOverlay';

describe('ReplayQuickTradeOverlay', () => {
  const PANEL_ID = 'panel-btcusd';

  beforeEach(() => {
    vi.clearAllMocks();
    __setBarReplayFlagOverridesForTests({ barReplay: true, replayTrading: true });
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
  });

  afterEach(() => {
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    __setBarReplayFlagOverridesForTests(null);
    cleanup();
  });

  it('renders the top-left One-Click Trading layout without [SIM] and executes simulated market SELL/BUY orders', () => {
    const simPlaceMarketOrder = vi.fn(() => ({ ok: true as const, data: {} as never }));

    useReplayStore.setState({
      activePanelId: PANEL_ID,
      status: 'playing',
      symbol: 'BTCUSD',
      simQuote: { bid: 61076.43, ask: 61102.49, spreadPoints: 2606, timeSec: 1_700_000_000 },
      simSymbolSnapshot: {
        symbol: 'BTCUSD',
        digits: 2,
        point: 0.01,
        contractSize: 1,
        minVolume: 0.01,
        maxVolume: 100,
        volumeStep: 0.01,
        spreadPoints: 2606,
        leverage: 100,
        commissionPerLot: 0,
        accountCurrency: 'USD',
      },
      simPlaceMarketOrder,
    });

    render(<ReplayQuickTradeOverlay panelId={PANEL_ID} />);

    const root = screen.getByTestId('bar-replay-quick-trade-overlay');
    expect(root.className).toContain('rtx-oct');
    expect(root.textContent).not.toContain('[SIM]');
    expect(screen.getByTestId('one-click-trading-row')).toBeInTheDocument();

    const sellBtn = screen.getByTestId('replay-quick-sell-btn');
    const buyBtn = screen.getByTestId('replay-quick-buy-btn');
    expect(sellBtn).not.toBeDisabled();
    expect(buyBtn).not.toBeDisabled();
    expect(sellBtn.textContent).toContain('61076.43');
    expect(sellBtn.textContent).toContain('SELL');
    expect(buyBtn.textContent).toContain('BUY');
    expect(buyBtn.textContent).toContain('61102.49');

    // Increase lot size from 0.01 to 0.02 via center chevron button
    fireEvent.click(screen.getByLabelText('Increase lot size'));
    const volInput = screen.getByTestId('replay-quick-vol-input') as HTMLInputElement;
    const volControl = screen.getByTestId('one-click-volume-control');
    expect(volInput.value).toBe('0.02');
    expect(volControl.style.getPropertyValue('--rtx-oct-lot-ch')).toBe('4');

    // Multi-digit lot values (e.g. 20.00) expand --rtx-oct-lot-ch so digits never clip
    fireEvent.change(volInput, { target: { value: '20.00' } });
    expect(volControl.style.getPropertyValue('--rtx-oct-lot-ch')).toBe('5');
    fireEvent.change(volInput, { target: { value: '0.02' } });
    expect(volControl.style.getPropertyValue('--rtx-oct-lot-ch')).toBe('4');

    // Click SELL and BUY -> calls simulated market order handler only
    fireEvent.click(sellBtn);
    expect(simPlaceMarketOrder).toHaveBeenCalledWith({ side: 'SELL', volume: 0.02 });

    fireEvent.click(buyBtn);
    expect(simPlaceMarketOrder).toHaveBeenCalledWith({ side: 'BUY', volume: 0.02 });

    // Up-tick updates button tick direction to 'up' (blue MT5 styling)
    act(() => {
      useReplayStore.setState({
        simQuote: { bid: 61120.00, ask: 61145.00, spreadPoints: 2500, timeSec: 1_700_000_060 },
      });
    });
    expect(screen.getByTestId('replay-quick-sell-btn')).toHaveAttribute('data-dir', 'up');
    expect(screen.getByTestId('replay-quick-buy-btn')).toHaveAttribute('data-dir', 'up');
  });

  it('allows SELL/BUY while paused by default, disables them when paused-trading flag is off, and hides when toggled off', () => {
    useReplayStore.setState({
      activePanelId: PANEL_ID,
      status: 'paused',
      symbol: 'BTCUSD',
      simQuote: { bid: 61076.43, ask: 61102.49, spreadPoints: 2606, timeSec: 1_700_000_000 },
      simSymbolSnapshot: {
        symbol: 'BTCUSD',
        digits: 2,
        point: 0.01,
        contractSize: 1,
        minVolume: 0.01,
        maxVolume: 100,
        volumeStep: 0.01,
        spreadPoints: 2606,
        leverage: 100,
        commissionPerLot: 0,
        accountCurrency: 'USD',
      },
    });

    const { rerender } = render(<ReplayQuickTradeOverlay panelId={PANEL_ID} visible />);
    expect(screen.getByTestId('replay-quick-sell-btn')).not.toBeDisabled();
    expect(screen.getByTestId('replay-quick-buy-btn')).not.toBeDisabled();

    // Respects explicit allowTradingWhilePaused: false override
    __setBarReplayFlagOverridesForTests({
      barReplay: true,
      replayTrading: true,
      allowTradingWhilePaused: false,
    });
    rerender(<ReplayQuickTradeOverlay panelId={PANEL_ID} visible />);
    expect(screen.getByTestId('replay-quick-sell-btn')).toBeDisabled();
    expect(screen.getByTestId('replay-quick-buy-btn')).toBeDisabled();

    rerender(<ReplayQuickTradeOverlay panelId={PANEL_ID} visible={false} />);
    expect(screen.queryByTestId('bar-replay-quick-trade-overlay')).toBeNull();
  });
});
