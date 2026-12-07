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
    expect(steppedTooltip).toHaveTextContent('10 Lakh → 20 Lakh → 30 Lakh → … → 100 Lakh trades');
    fireEvent.mouseLeave(steppedBtn);

    const countBtn = screen.getByTestId('one-cr-count-button');
    fireEvent.mouseEnter(countBtn);
    const countTooltip = screen.getByTestId('one-cr-count-tooltip');
    expect(countTooltip).toHaveTextContent('For 1 Cr counting trade');
    expect(countTooltip).toHaveTextContent('Counts 1, 2, 3, 4…');
    fireEvent.mouseLeave(countBtn);
  });

  it('Button 1 places trades in 10 Lakh -> 20 Lakh -> ... -> 100 Lakh milestones on 1 click under StrictMode', async () => {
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

    fireEvent.click(screen.getByTestId('one-cr-stepped-button'));

    await waitFor(() => {
      expect(screen.getByTestId('one-cr-stepped-complete')).toBeInTheDocument();
    });

    expect(executeSteppedOrder).toHaveBeenCalledTimes(10);
    expect(screen.getByTestId('one-cr-stepped-lakh-value')).toHaveTextContent('100 Lakh (1 Cr)');
    const milestones = screen.getByTestId('one-cr-milestones').querySelectorAll('[data-state="completed"]');
    expect(milestones).toHaveLength(10);
  });

  it('Button 2 counts 1, 2, 3, 4... on click under StrictMode', async () => {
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

    fireEvent.click(screen.getByTestId('one-cr-count-button'));

    await waitFor(() => {
      expect(executeCountOrder).toHaveBeenCalledTimes(4);
      expect(screen.getByTestId('one-cr-count-live-value')).toHaveTextContent('4');
    });
  });

  it('prompts trading auth when signed out and does not fire orders', () => {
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
      expect(authRequested).toHaveBeenCalledOnce();
      expect(executeSteppedOrder).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, authRequested);
    }
  });
});
