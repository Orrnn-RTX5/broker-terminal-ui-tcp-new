// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../services/api';
import { useAppStore } from '../store/useAppStore';
import { useDealingStore } from '../store/useDealingStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { DealingShellHost } from './dealing/DealingShellHost';
import { OrderPanelDialog, resolveSymbolExecutionMode } from './OrderPanelDialog';

vi.mock('../hooks/useSymbolMarketStatus', () => ({
  useSymbolMarketStatus: () => ({
    symbol: 'EURUSD',
    status: 'open',
    isOpen: true,
    isTradeBlocked: false,
    label: 'Market Open',
    loading: false,
    error: null,
    refreshedAt: 1,
  }),
}));

vi.mock('../hooks/useLiveMarketData', () => ({
  useLiveOrderBook: () => ({
    bids: [{ price: 1.085, volume: 100 }],
    asks: [{ price: 1.0852, volume: 100 }],
    spread: 0.0002,
    timestamp: Date.now(),
  }),
}));

describe('resolveSymbolExecutionMode', () => {
  it('defaults absent execution mode to Market and maps 0..3 and case-insensitive strings', () => {
    expect(resolveSymbolExecutionMode(null)).toEqual({ ok: true, mode: 'Market', explicit: false });
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD' })).toEqual({ ok: true, mode: 'Market', explicit: false });
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD', trade_exemode: 0 })).toEqual({ ok: true, mode: 'Request', explicit: true });
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD', trade_exemode: 1 })).toEqual({ ok: true, mode: 'Instant', explicit: true });
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD', trade_exemode: 2 })).toEqual({ ok: true, mode: 'Market', explicit: true });
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD', trade_exemode: 3 })).toEqual({ ok: true, mode: 'Exchange', explicit: true });
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD', execution_mode: 'InStAnT' })).toEqual({ ok: true, mode: 'Instant', explicit: true });
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD', executionMode: 'REQUEST' })).toEqual({ ok: true, mode: 'Request', explicit: true });
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD', brokerSpecification: { trade_exemode: 'exchange' } })).toEqual({
      ok: true,
      mode: 'Exchange',
      explicit: true,
    });
  });

  it('fails closed on explicit unknown string or numeric code', () => {
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD', execution_mode: 'unsupported' })).toEqual({
      ok: false,
      rawValue: 'unsupported',
    });
    expect(resolveSymbolExecutionMode({ symbol: 'EURUSD', trade_exemode: 99 })).toEqual({
      ok: false,
      rawValue: '99',
    });
  });
});

describe('OrderPanelDialog execution modes, requote, fail-closed, and investor read-only', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useAppStore.getState().reset();
    useDealingStore.getState().reset();
    useSettingsStore.getState().resetToDefaults();
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '9003',
      isInvestorSession: false,
    });
    useAppStore.getState().setTicks({
      EURUSD: {
        symbol: 'EURUSD',
        bid: 1.085,
        ask: 1.0852,
        spread: 0.0002,
        timestamp: Date.now(),
        digits: 5,
      },
      XAUUSD: {
        symbol: 'XAUUSD',
        bid: 2500.1,
        ask: 2500.4,
        spread: 0.3,
        timestamp: Date.now(),
        digits: 2,
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    useDealingStore.getState().reset();
    useAppStore.getState().reset();
  });

  it('Instant Execution sends ask/bid price + deviation and opens RequoteDialog via DealingShellHost on 10004 requote', async () => {
    useSettingsStore.getState().updateTradeSettings({
      defaultDeviationMode: 'default',
      defaultDeviation: 4,
    });
    const onSubmitOrder = vi.fn().mockImplementation(async () => {
      useDealingStore.getState().applyEvent({
        requestId: '11111111-1111-4111-8111-111111111111',
        accountLogin: 9003,
        symbol: 'EURUSD',
        side: 'buy',
        volume: 0.01,
        price: 1.0852,
        bid: 1.0851,
        ask: 1.0855,
        digits: 5,
        phase: 'requoted',
        requoteId: '22222222-2222-4222-8222-222222222222',
        expiresAtMs: Date.now() + 5000,
        serverNowMs: Date.now(),
        retcode: 10004,
      });
      throw new Error('REQUOTE (10004): price moved');
    });

    render(
      <>
        <OrderPanelDialog
          isOpen
          onClose={vi.fn()}
          symbol="EURUSD"
          currentPrice={{ bid: 1.085, ask: 1.0852 }}
          onSubmitOrder={onSubmitOrder}
          instruments={[{ symbol: 'EURUSD', digits: 5, trade_exemode: 1 }]}
        />
        <DealingShellHost accountId="9003" getAccountLogin={() => 9003} />
      </>,
    );

    expect(screen.getByTestId('order-execution-mode-label')).toHaveTextContent(/Instant Execution/i);
    expect(screen.getByLabelText('Deviation')).toHaveValue('4');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    });

    expect(onSubmitOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'buy',
        symbol: 'EURUSD',
        price: 1.0852,
        deviation: 4,
        executionMode: 'Instant',
      }),
    );

    expect(await screen.findByRole('button', { name: /Accept @ 1\.08550/i })).toBeInTheDocument();
    expect(screen.getByTestId('requote-ask')).toHaveTextContent('1.08550');
  });

  it('Exchange Execution executes at market/book price without sending Instant quote-price band', async () => {
    const onSubmitOrder = vi.fn().mockResolvedValue(undefined);
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
        instruments={[{ symbol: 'EURUSD', digits: 5, executionMode: 'Exchange' }]}
      />,
    );

    expect(screen.getByTestId('order-execution-mode-label')).toHaveTextContent(/Exchange Execution/i);
    expect(screen.queryByLabelText('Deviation')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sell' }));
    });

    expect(onSubmitOrder).toHaveBeenCalledTimes(1);
    const submitted = onSubmitOrder.mock.calls[0][0] as Record<string, unknown>;
    expect(submitted.type).toBe('sell');
    expect(submitted.executionMode).toBe('Exchange');
    expect(submitted.price).toBeUndefined();
    expect(submitted.deviation).toBeUndefined();
  });

  it('Request Execution enforces two-step Request Quote -> countdown + quoted Bid/Ask -> Confirm, and auto-expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);

    const requestQuoteSpy = vi.spyOn(api.orders, 'requestQuote').mockResolvedValue({
      request_id: 'rq-step-1',
      state: 'TA_PRICE',
      side: 'buy',
      bid: 1.0849,
      ask: 1.0853,
      price: 1.0853,
      re_timeout_ms: 3000,
      created_at_ms: 1_700_000_000_000,
      expires_at_ms: 1_700_000_003_000,
    });
    const confirmSpy = vi.spyOn(api.orders, 'confirmRequestQuote').mockResolvedValue({
      state: 'EXECUTED',
      request_id: 'rq-step-1',
      order_ticket: 11,
      position_ticket: 22,
      deal_ticket: 33,
      fill_price: 1.0853,
    });
    const onClose = vi.fn();
    const onSubmitOrder = vi.fn();

    render(
      <OrderPanelDialog
        isOpen
        onClose={onClose}
        symbol="EURUSD"
        symbols={['EURUSD', 'XAUUSD']}
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
        instruments={[
          { symbol: 'EURUSD', digits: 5, trade_exemode: 0 },
          { symbol: 'XAUUSD', digits: 2, trade_exemode: 0 },
        ]}
      />,
    );

    expect(screen.getByTestId('order-execution-mode-label')).toHaveTextContent(/Request Execution/i);
    const sellBtn = screen.getByRole('button', { name: 'Sell' });
    const buyBtn = screen.getByRole('button', { name: 'Buy' });
    expect(sellBtn).toBeDisabled();
    expect(buyBtn).toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('order-request-quote-btn'));
    });

    expect(requestQuoteSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        account_login: 9003,
        symbol: 'EURUSD',
        side: 'buy',
        volume: 0.01,
      }),
    );
    expect(screen.getByTestId('order-request-quote-panel')).toHaveTextContent('1.08490 / 1.08530');
    expect(screen.getByTestId('order-request-quote-countdown')).toHaveTextContent('3s');
    expect(sellBtn).not.toBeDisabled();
    expect(buyBtn).not.toBeDisabled();

    // Advance 3s -> quote auto-expires and locks Sell/Buy again
    await act(async () => {
      vi.advanceTimersByTime(3100);
    });
    expect(screen.queryByTestId('order-request-quote-panel')).toBeNull();
    expect(sellBtn).toBeDisabled();
    expect(buyBtn).toBeDisabled();

    // Request again -> volume change invalidates active quote
    requestQuoteSpy.mockResolvedValueOnce({
      request_id: 'rq-step-2',
      state: 'TA_PRICE',
      side: 'buy',
      bid: 1.0848,
      ask: 1.0854,
      price: 1.0854,
      re_timeout_ms: 5000,
      created_at_ms: Date.now(),
      expires_at_ms: Date.now() + 5000,
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('order-request-quote-btn'));
    });
    expect(buyBtn).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText('Volume'), { target: { value: '0.05' } });
    expect(screen.queryByTestId('order-request-quote-panel')).toBeNull();
    expect(buyBtn).toBeDisabled();

    // Request for new volume 0.05 and confirm via Buy
    requestQuoteSpy.mockResolvedValueOnce({
      request_id: 'rq-step-3',
      state: 'TA_PRICE',
      side: 'buy',
      bid: 1.0848,
      ask: 1.0854,
      price: 1.0854,
      re_timeout_ms: 5000,
      created_at_ms: Date.now(),
      expires_at_ms: Date.now() + 5000,
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('order-request-quote-btn'));
    });
    await act(async () => {
      fireEvent.click(buyBtn);
    });

    expect(confirmSpy).toHaveBeenCalledWith(
      'rq-step-3',
      expect.objectContaining({ request_id: 'rq-step-3', account_login: 9003 }),
    );
    expect(onSubmitOrder).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('fails closed on unsupported execution mode with explicit banner and disabled execution actions', () => {
    const onSubmitOrder = vi.fn();
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
        instruments={[{ symbol: 'EURUSD', digits: 5, execution_mode: 'unsupported' }]}
      />,
    );

    expect(screen.getByTestId('order-unsupported-exec-mode-banner')).toHaveTextContent(/unsupported/i);
    expect(screen.getByRole('button', { name: 'Sell' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();

    fireEvent.change(screen.getByTestId('order-type-select'), { target: { value: 'Buy Limit' } });
    fireEvent.change(screen.getByLabelText('Price'), { target: { value: '1.08000' } });
    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
    expect(onSubmitOrder).not.toHaveBeenCalled();
  });

  it('blocks investor read-only session with status notice and disabled Sell/Buy/Request buttons', async () => {
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '9003',
      isInvestorSession: true,
    });
    const requestQuoteSpy = vi.spyOn(api.orders, 'requestQuote');
    const onSubmitOrder = vi.fn();

    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
        instruments={[{ symbol: 'EURUSD', digits: 5, trade_exemode: 0 }]}
      />,
    );

    expect(screen.getByTestId('order-readonly-notice')).toHaveTextContent(/read-only/i);
    expect(screen.getByTestId('order-request-quote-btn')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Sell' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();

    fireEvent.click(screen.getByTestId('order-request-quote-btn'));
    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    expect(requestQuoteSpy).not.toHaveBeenCalled();
    expect(onSubmitOrder).not.toHaveBeenCalled();
  });

  it('normalizes UI fill_policy labels to canonical FOK/IOC/BOC/RETURN when requesting quotes and blocks Bar Replay', async () => {
    const requestQuoteSpy = vi.spyOn(api.orders, 'requestQuote').mockResolvedValue({
      request_id: 'rq-fp-1',
      state: 'TA_PRICE',
      side: 'buy',
      bid: 1.085,
      ask: 1.0852,
      price: 1.0852,
      re_timeout_ms: 5000,
      created_at_ms: Date.now(),
      expires_at_ms: Date.now() + 5000,
    });

    const cases: Array<[string, string, number]> = [
      ['Fill or Kill', 'FOK', 1],
      ['Immediate or Cancel', 'IOC', 2],
      ['Return', 'RETURN', 3],
      ['Book or Cancel', 'BOC', 4],
    ];

    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={vi.fn()}
        instruments={[{ symbol: 'EURUSD', digits: 5, trade_exemode: 0, filling_mode: 15 }]}
      />,
    );

    const fillSelect = screen.getByLabelText('Fill policy');
    for (const [uiLabel, canonical, code] of cases) {
      fireEvent.change(fillSelect, { target: { value: uiLabel } });
      await act(async () => {
        fireEvent.click(screen.getByTestId('order-request-quote-btn'));
      });
      expect(requestQuoteSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          fill_policy: canonical,
          fill_policy_code: code,
        }),
      );
    }

    const { registerReplayLiveTradingBlock, clearAllReplayLiveTradingBlocks } = await import('../features/bar-replay/liveOrderGuard');
    registerReplayLiveTradingBlock('chart-replay-panel');
    try {
      const countBeforeReplay = requestQuoteSpy.mock.calls.length;
      await act(async () => {
        fireEvent.click(screen.getByTestId('order-request-quote-btn'));
      });
      expect(requestQuoteSpy).toHaveBeenCalledTimes(countBeforeReplay);
      expect(screen.getByRole('alert')).toHaveTextContent('Trading is disabled during replay');
    } finally {
      clearAllReplayLiveTradingBlocks();
    }
  });
});
