// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { tradeApi } from '../api/trade';
import { useTradeStreamRuntime } from '../app/trading/useTradeStreamRuntime';
import { TradeTab } from '../features/bottom-dock/trade/TradeTab';
import { useBottomDockStoreBridge } from '../features/bottom-dock/useBottomDockStoreBridge';
import { useAppStore } from '../store/useAppStore';
import { OrderPanelDialog } from './OrderPanelDialog';

vi.mock('../hooks/useSymbolMarketStatus', () => ({
  useSymbolMarketStatus: () => ({ status: 'open', isOpen: true, isTradeBlocked: false }),
}));

const noop = () => {};
const { account, accountDisplayOverride, accountId } = useAppStore.getState();

afterEach(() => {
  cleanup();
  useAppStore.setState({ account, accountDisplayOverride, accountId });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(['metrics', 'account'])('marks the dock stale after a status-only %s frame and keeps the order dialog unblocked', async (channel) => {
  vi.useFakeTimers();
  vi.spyOn(tradeApi.market, 'calculateMargin').mockResolvedValue({
    symbol: 'XAUUSD', volume: 0.01, required_margin: 5, currency: 'USD',
  });
  useAppStore.getState().setAccount(null);
  useAppStore.setState({ accountId: '211' });
  let receive: ((packet: unknown) => void) | undefined;

  function Harness() {
    const { account } = useBottomDockStoreBridge();
    useTradeStreamRuntime({
      isAuthenticated: true,
      subscribe: (_channel, handler) => { receive = handler; return noop; },
      isSessionActive: () => true,
      getAcceptedChannelLogin: () => 211,
      getLiveTradingLogin: () => 211,
      incrementPositionsStreamVersion: noop,
      hasServerClosedTicket: () => false,
      markServerClosedTickets: noop,
      markTradeWsMessage: noop,
      reconcileOptimisticClosedPositions: rows => rows,
      refreshOrdersAndHistory: async () => {},
      reloadMarketSymbols: noop,
    });
    return <>
      <OrderPanelDialog isOpen onClose={noop} onSubmitOrder={noop}
        symbol="XAUUSD" currentPrice={{ bid: 2000, ask: 2001 }}
        instruments={[{ symbol: 'XAUUSD', digits: 2, contractSize: 100 }]} />
      <TradeTab account={account} storeBackedAccount positions={[]}
        formatMoney={value => value?.toFixed(2) ?? '—'} onClosePosition={noop}
        onModifyPosition={noop} loading={false} error={null} />
    </>;
  }

  const { container } = render(<Harness />);
  const staleFooterMetrics = () => container.querySelectorAll('.rtx-trade-footer [data-metrics-stale="true"]');
  const send = (data: object, publication_token: string) => act(() => {
    receive!({ channel: `${channel}.211`, data: { login: 211, ...data, publication_token } });
  });
  send({ balance: 712, equity: 701, used_margin: 12, free_margin: 689 }, '10000000000000000401');
  const funded = useAppStore.getState().account;
  expect(funded).toMatchObject({ balance: 712, freeMargin: 689, hasBackendFreeMargin: true });
  expect(staleFooterMetrics()).toHaveLength(0);

  send({ status: 'stale' }, '10000000000000000402');
  await act(async () => { vi.advanceTimersByTime(30); });

  expect(useAppStore.getState().account).toBe(funded);
  expect(useAppStore.getState().account).toMatchObject({ balance: 712, freeMargin: 689, hasBackendFreeMargin: true });
  expect(screen.queryByTestId('order-insufficient-margin-notice')).toBeNull();
  expect(screen.getByRole('dialog', { name: /New Order/i })).toBeVisible();
  expect(staleFooterMetrics()).toHaveLength(7);
});
