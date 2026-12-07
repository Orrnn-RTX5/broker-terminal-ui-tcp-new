// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OneCrTradeControls } from './OneCrTradeControls';
import { TRADING_AUTH_REQUEST_EVENT } from '../../services/tradingAuthGate';
import { useAppStore } from '../../store/useAppStore';

const originalStoreSnapshot = {
  isAuthenticated: useAppStore.getState().isAuthenticated,
  accountId: useAppStore.getState().accountId,
  authToken: useAppStore.getState().authToken,
  tokenExpiresAt: useAppStore.getState().tokenExpiresAt,
};

afterEach(() => {
  cleanup();
  useAppStore.setState(originalStoreSnapshot);
  vi.restoreAllMocks();
});

describe('OneCrTradeControls (production two-button toolbar)', () => {
  it('renders both buttons in production without any local-only gating in TopToolbar.tsx', () => {
    const toolbarSource = readFileSync(
      resolve(process.cwd(), 'src/components/layout/TopToolbar.tsx'),
      'utf8',
    );
    expect(toolbarSource).toContain("import { OneCrTradeControls } from './OneCrTradeControls';");
    expect(toolbarSource).toContain('<OneCrTradeControls');
    expect(toolbarSource).not.toContain('LocalOneCrTradeControl');

    render(<OneCrTradeControls symbol="XAUUSD" />);
    expect(screen.getByTestId('one-cr-stepped-button')).toBeInTheDocument();
    expect(screen.getByTestId('one-cr-count-button')).toBeInTheDocument();
  });

  it('shows hover tooltips for both buttons ("For 1 Cr trade" and "For 1 Cr counting trade")', () => {
    render(<OneCrTradeControls symbol="XAUUSD" />);

    const steppedBtn = screen.getByTestId('one-cr-stepped-button');
    fireEvent.mouseEnter(steppedBtn);
    const steppedTooltip = screen.getByTestId('one-cr-stepped-tooltip');
    expect(steppedTooltip).toHaveTextContent('For 1 Cr trade');
    expect(steppedTooltip).toHaveTextContent('10 Lakh → 20 Lakh → … → 100 Lakh trades');
    fireEvent.mouseLeave(steppedBtn);

    const countBtn = screen.getByTestId('one-cr-count-button');
    fireEvent.mouseEnter(countBtn);
    const countTooltip = screen.getByTestId('one-cr-count-tooltip');
    expect(countTooltip).toHaveTextContent('For 1 Cr counting trade');
    expect(countTooltip).toHaveTextContent('1L–100L');
    fireEvent.mouseLeave(countBtn);
  });

  it('never auto-starts on toolbar click; Button 1 only places trades after clicking Start inside the panel', async () => {
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '200034',
      authToken: 'test-token',
      tokenExpiresAt: Date.now() + 60_000,
    });

    const executeSteppedOrder = vi.fn(async () => undefined);

    render(
      <StrictMode>
        <OneCrTradeControls
          symbol="XAUUSD"
          executeSteppedOrder={executeSteppedOrder}
          steppedTarget={10}
          steppedMilestoneSize={1}
        />
      </StrictMode>,
    );

    // Clicking the toolbar trigger opens the panel in idle state without placing orders.
    fireEvent.click(screen.getByTestId('one-cr-stepped-button'));
    expect(screen.getByTestId('one-cr-stepped-popover')).toBeInTheDocument();
    expect(screen.getByTestId('one-cr-stepped-button')).toHaveAttribute('data-status', 'idle');
    expect(executeSteppedOrder).not.toHaveBeenCalled();

    // Explicitly clicking Start runs the 10 Lakh -> ... -> 100 Lakh progression.
    fireEvent.click(screen.getByTestId('one-cr-stepped-start-button'));

    await waitFor(() => {
      expect(screen.getByTestId('one-cr-stepped-complete')).toBeInTheDocument();
    });

    expect(executeSteppedOrder).toHaveBeenCalledTimes(10);
    expect(screen.getByTestId('one-cr-stepped-lakh-value')).toHaveTextContent('100 Lakh (1 Cr)');
    const milestones = screen.getByTestId('one-cr-milestones').querySelectorAll('[data-state="completed"]');
    expect(milestones).toHaveLength(10);
  });

  it('Button 2 stays idle until Start is clicked and offers 1 Lakh, 5 Lakh, 10 Lakh to 100 Lakh presets', async () => {
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '200034',
      authToken: 'test-token',
      tokenExpiresAt: Date.now() + 60_000,
    });

    const executeCountOrder = vi.fn(async () => undefined);

    render(
      <StrictMode>
        <OneCrTradeControls
          symbol="XAUUSD"
          executeCountOrder={executeCountOrder}
          countTarget={4}
        />
      </StrictMode>,
    );

    // Clicking toolbar button opens popover in idle mode — zero orders placed.
    fireEvent.click(screen.getByTestId('one-cr-count-button'));
    expect(screen.getByTestId('one-cr-count-popover')).toBeInTheDocument();
    expect(screen.getByTestId('one-cr-count-button')).toHaveAttribute('data-status', 'idle');
    expect(executeCountOrder).not.toHaveBeenCalled();

    // Verify Lakh target presets exist (1L, 5L, 10L ... 100L) and update target display.
    expect(screen.getByTestId('one-cr-count-preset-1L')).toHaveTextContent('1 Lakh');
    expect(screen.getByTestId('one-cr-count-preset-5L')).toHaveTextContent('5 Lakh');
    expect(screen.getByTestId('one-cr-count-preset-10L')).toHaveTextContent('10 Lakh');
    expect(screen.getByTestId('one-cr-count-preset-50L')).toHaveTextContent('50 Lakh');
    expect(screen.getByTestId('one-cr-count-preset-100L')).toHaveTextContent('100 Lakh');

    // Selecting 5 Lakh updates the displayed target & Start label without starting.
    fireEvent.click(screen.getByTestId('one-cr-count-preset-5L'));
    expect(screen.getByTestId('one-cr-count-preset-5L')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('one-cr-count-target-value')).toHaveTextContent('/ 500,000');
    expect(screen.getByTestId('one-cr-count-start-button')).toHaveTextContent('Start 5 Lakh');
    expect(executeCountOrder).not.toHaveBeenCalled();

    // Re-mount with small target 4 and explicitly click Start to verify execution.
    cleanup();
    render(
      <StrictMode>
        <OneCrTradeControls
          symbol="XAUUSD"
          executeCountOrder={executeCountOrder}
          countTarget={4}
        />
      </StrictMode>,
    );
    fireEvent.click(screen.getByTestId('one-cr-count-button'));
    expect(executeCountOrder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('one-cr-count-start-button'));

    await waitFor(() => {
      expect(executeCountOrder).toHaveBeenCalledTimes(4);
      expect(screen.getByTestId('one-cr-count-live-value')).toHaveTextContent('4');
    });
  });

  it('prompts trading auth when clicking Start while signed out and does not fire orders', () => {
    useAppStore.setState({
      isAuthenticated: false,
      accountId: '',
      authToken: null,
      tokenExpiresAt: 0,
    });
    const authRequested = vi.fn();
    const executeSteppedOrder = vi.fn(async () => undefined);
    window.addEventListener(TRADING_AUTH_REQUEST_EVENT, authRequested);
    try {
      render(
        <OneCrTradeControls
          symbol="XAUUSD"
          executeSteppedOrder={executeSteppedOrder}
        />,
      );
      fireEvent.click(screen.getByTestId('one-cr-stepped-button'));
      expect(authRequested).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('one-cr-stepped-start-button'));
      expect(authRequested).toHaveBeenCalledOnce();
      expect(executeSteppedOrder).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, authRequested);
    }
  });
});
