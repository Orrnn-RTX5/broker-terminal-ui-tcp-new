// @vitest-environment jsdom
import { act, cleanup, render, within } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TradeTab } from './TradeTab';
import { ExposureTab } from '../exposure/ExposureTab';
import { useBottomDockStoreBridge } from '../useBottomDockStoreBridge';
import { normalizeAccountMetrics } from '../../../services/accountMetrics';
import { invalidateLiveQuote, resetLiveQuotesForTests, setLiveQuote } from '../../../services/liveQuotes';
import { useAppStore, type Account } from '../../../store/useAppStore';
import { createLiveAccountMetrics } from '../../../hooks/useLiveAccountMetrics';
import type { ToolboxTradePosition } from '../../../hooks/useToolboxTradeData';
import { useTradeStreamRuntime } from '../../../app/trading/useTradeStreamRuntime';
import * as aggregates from '../../../services/livePositionAggregates';

const position: ToolboxTradePosition & Record<string, unknown> = {
  id: 1, symbol: 'EURUSD', side: 'BUY', volume: 1, openPrice: 1.1, currentPrice: 1.1,
  calc_mode: 'forex', profit_currency: 'USD', lot_divisor: 1, digits: 5,
  contract_size: 100_000, profit: 0, unrealizedPnL: 0, openTime: '2026-01-01T00:00:00Z',
  sl: 0, tp: 0, swap: 0, commission: 0,
};
const positions = [position];
const formatMoney = (value: number | null | undefined) => value?.toFixed(2) ?? '—';
const onClosePosition = vi.fn();
const onModifyPosition = vi.fn();

function DockMetrics({ rows = positions, onTradeCommit, onExposureCommit }: {
  rows?: typeof positions; onTradeCommit?: () => void; onExposureCommit?: () => void;
}) {
  const { account } = useBottomDockStoreBridge();
  return (
    <>
      <Profiler id="trade" onRender={onTradeCommit ?? noop}>
        <TradeTab positions={rows} account={account} storeBackedAccount formatMoney={formatMoney}
          onClosePosition={onClosePosition} onModifyPosition={onModifyPosition} loading={false} error={null} />
      </Profiler>
      <Profiler id="exposure" onRender={onExposureCommit ?? noop}>
        <ExposureTab positions={rows} account={account} storeBackedAccount formatMoney={formatMoney} />
      </Profiler>
    </>
  );
}

const noop = () => {};

function publish(fields: Record<string, unknown>, previous: Account | null) {
  const account = normalizeAccountMetrics(fields, previous, { scope: 'acct-1' });
  act(() => useAppStore.getState().setAccount(account));
  return account;
}

describe('TradeTab and ExposureTab account freshness', () => {
  afterEach(() => {
    cleanup();
    useAppStore.getState().setAccount(null);
    resetLiveQuotesForTests();
    vi.useRealTimers();
  });

  it('shows named zero and stale values through quotes and partial recovery in both tabs', async () => {
    vi.useFakeTimers();
    localStorage.clear();
    let receive: ((packet: unknown) => void) | undefined;
    function StreamDock() {
      useTradeStreamRuntime({
        isAuthenticated: true,
        subscribe: (_channel, handler) => { receive = handler; return noop; },
        isSessionActive: () => true,
        getAcceptedChannelLogin: () => 123,
        getLiveTradingLogin: () => 123,
        incrementPositionsStreamVersion: noop,
        hasServerClosedTicket: () => false,
        markServerClosedTickets: noop,
        markTradeWsMessage: noop,
        reconcileOptimisticClosedPositions: (rows) => rows,
        refreshOrdersAndHistory: async () => {},
        reloadMarketSymbols: noop,
      });
      return <DockMetrics />;
    }
    const { container } = render(<StreamDock />);
    const deliver = (data: Record<string, unknown>) => act(() => receive!({ channel: 'metrics.123', data: { login: 123, ...data } }));
    const trade = within(container.querySelector<HTMLElement>('.rtx-trade-footer')!);
    const exposure = within(container.querySelector<HTMLElement>('.rtx-exposure-account-bar')!);
    const expectMetric = (label: string, value: string, stale: boolean) => {
      const tradeMetric = trade.getByText(label).parentElement!;
      const exposureMetric = exposure.getByText(label + ':').nextElementSibling!;
      for (const metric of [tradeMetric, exposureMetric]) {
        expect(metric.lastElementChild ?? metric).toHaveTextContent(value);
        if (stale) {
          expect(metric).toHaveAttribute('data-metrics-stale', 'true');
          expect(metric).toHaveAttribute('aria-description', 'Stale account metric');
          expect(metric.getAttribute('title')).toContain('Stale account metric');
        } else {
          expect(metric).not.toHaveAttribute('data-metrics-stale');
        }
      }
    };
    const expectNoCredit = () => {
      expect(trade.queryByText('Credit')).toBeNull();
      expect(exposure.queryByText('Credit:')).toBeNull();
    };
    const quote = async (bid: number) => {
      await act(async () => {
        setLiveQuote({ symbol: 'EURUSD', bid, ask: bid + 0.0001 });
        await vi.advanceTimersByTimeAsync(100);
      });
    };
    const numbers = { balance: 100, credit: 0, equity: 100, used_margin: 0, free_margin: 0, margin_level: 777 };
    deliver({ status: 'stale', publication_token: '10000000000000000001' });
    expectMetric('Balance', '—', true);
    expectMetric('Margin', '—', true);
    deliver({ ...numbers, publication_token: '10000000000000000002' });
    expectMetric('Margin', '0.00', false);
    expectMetric('Level', '—', false);
    expectNoCredit();
    deliver({ balance: 102, publication_token: '10000000000000000003' });
    expectMetric('Equity', '100.00', false);
    expectMetric('Margin', '0.00', false);
    deliver({ ...numbers, status: 'stale', publication_token: '10000000000000000004' });
    await quote(1.101);
    expectMetric('Margin', '0.00', true);
    expectMetric('Free margin', '0.00', true);
    expectNoCredit();
    deliver({ ...numbers, credit: 25, equity: 125, used_margin: 10, free_margin: 115, margin_level: 1250,
      publication_token: '10000000000000000005' });
    deliver({ status: 'stale', publication_token: '10000000000000000006' });
    await quote(1.102);
    expectMetric('Credit', '25.00', true);
    expectMetric('Equity', '125.00', true);
    expectMetric('Level', '1250.00%', true);
    deliver({ balance: 101, free_margin: null, publication_token: '10000000000000000007' });
    await quote(1.103);
    expectMetric('Balance', '101.00', false);
    expectMetric('Credit', '25.00', true);
    expectMetric('Equity', '125.00', true);
    expectMetric('Margin', '10.00', true);
    expectMetric('Level', '1250.00%', true);
    expectMetric('Free margin', '—', false);
  });
  it('shares one live projection between the tabs and resets it on the next server frame', async () => {
    const compute = vi.spyOn(aggregates, 'computeLiveAccountMetricsFromAggregates');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    localStorage.clear();
    const fields = { currency: 'USD', currency_digits: 2, balance: 100, credit: 20, equity: 120,
      floating_pnl: 0, used_margin: 10, free_margin: 110, margin_level: 1200 };
    let account = publish({ ...fields, publication_token: '10000000000000000001' }, null);
    const onTradeCommit = vi.fn();
    const onExposureCommit = vi.fn();
    const parentCommit = vi.fn();
    function ProfiledDock() {
      useBottomDockStoreBridge();
      parentCommit();
      return <DockMetrics onTradeCommit={onTradeCommit} onExposureCommit={onExposureCommit} />;
    }
    const { container } = render(<ProfiledDock />);
    const trade = within(container.querySelector<HTMLElement>('.rtx-trade-footer')!);
    const exposure = within(container.querySelector<HTMLElement>('.rtx-exposure-account-bar')!);
    const assertFigures = (equity: string, free: string, level: string) => {
      expect(trade.getByText('Equity').nextElementSibling).toHaveTextContent(equity);
      expect(trade.getByText('Free margin').nextElementSibling).toHaveTextContent(free);
      expect(trade.getByText('Level').nextElementSibling).toHaveTextContent(level);
      expect(exposure.getByText('Equity:').nextElementSibling).toHaveTextContent(equity);
      expect(exposure.getByText('Free margin:').nextElementSibling).toHaveTextContent(free);
      expect(exposure.getByText('Level:').nextElementSibling).toHaveTextContent(level);
      expect(container.querySelector<HTMLTableRowElement>('.rtx-exposure-table tbody tr')?.cells[3]).toHaveTextContent(free);
    };
    assertFigures('120.00', '110.00', '1200.00%');
    for (const spy of [parentCommit, onTradeCommit, onExposureCommit, compute]) spy.mockClear();
    account = publish({ ...fields, publication_token: '10000000000000000002' }, account);
    expect(parentCommit).not.toHaveBeenCalled();
    expect(onTradeCommit).not.toHaveBeenCalled();
    expect(onExposureCommit).not.toHaveBeenCalled();
    expect(container.querySelector('.rtx-trade-footer')).toHaveAttribute('data-metrics-publication-token', '10000000000000000002');
    await act(async () => {
      for (const bid of [1.1001, 1.1002, 1.1003]) {
        setLiveQuote({ symbol: 'EURUSD', bid, ask: bid + 0.0001, timestamp: performance.timeOrigin + performance.now() });
      }
      await vi.advanceTimersByTimeAsync(100);
    });
    assertFigures('150.00', '140.00', '1500.00%');
    expect(compute).toHaveBeenCalledTimes(1);
    expect(parentCommit).not.toHaveBeenCalled();
    expect(onTradeCommit).toHaveBeenCalledTimes(1);
    expect(onExposureCommit).toHaveBeenCalledTimes(1);
    account = publish({ ...fields, publication_token: '10000000000000000003' }, account);
    assertFigures('120.00', '110.00', '1200.00%');
    expect(parentCommit).not.toHaveBeenCalled();
    account = publish({ ...fields, equity: 151, free_margin: 141, margin_level: 1510,
      publication_token: '10000000000000000004' }, account);
    assertFigures('151.00', '141.00', '1510.00%');
    await act(async () => {
      setLiveQuote({ symbol: 'EURUSD', bid: 1.101, ask: 1.1011, timestamp: 1_000 });
      await vi.advanceTimersByTimeAsync(100);
    });
    assertFigures('151.00', '141.00', '1510.00%');
    parentCommit.mockClear();
    account = publish({ ...fields, equity: 151, free_margin: 141, margin_level: 1510, calculation_version: 'fixture-v2',
      publication_token: '10000000000000000005' }, account);
    expect(trade.getByTestId('trade-footer-calculation-badge')).toHaveTextContent('fixture-v2');
    expect(parentCommit).not.toHaveBeenCalled();
    publish({ status: 'stale', publication_token: '10000000000000000006' }, account);
    assertFigures('151.00', '141.00', '1510.00%');
    expect(trade.getByText('Equity').parentElement).toHaveAttribute('data-metrics-stale', 'true');
    expect(exposure.getByText('Equity:').nextElementSibling).toHaveAttribute('data-metrics-stale', 'true');
    compute.mockRestore();
  });

  it('expires a projected quote in both tabs during silence and recovers on a quote or account frame', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const fields = { currency: 'USD', currency_digits: 2, balance: 100, equity: 100, floating_pnl: 0,
      used_margin: 10, free_margin: 90, margin_level: 1000 };
    const account = publish({ ...fields, publication_token: '10000000000000000001' }, null);
    const { container } = render(<DockMetrics />);
    const trade = within(container.querySelector<HTMLElement>('.rtx-trade-footer')!);
    const exposure = within(container.querySelector<HTMLElement>('.rtx-exposure-account-bar')!);
    const expectEquity = (value: string, stale: boolean) => {
      for (const marker of [trade.getByText('Equity').parentElement!, exposure.getByText('Equity:').nextElementSibling!]) {
        expect(marker).toHaveTextContent(value);
        expect(marker.getAttribute('data-metrics-stale')).toBe(stale ? 'true' : null);
      }
    };
    const tick = (bid: number) => act(async () => {
      setLiveQuote({ symbol: 'EURUSD', bid, ask: bid + 0.0001, timestamp: performance.timeOrigin + performance.now() });
      await vi.advanceTimersByTimeAsync(100);
    });
    await tick(1.1003);
    expectEquity('130.00', false);
    const expire = () => act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await expire();
    expectEquity('100.00', true);
    await tick(1.1002);
    expectEquity('120.00', false);
    await expire();
    expectEquity('100.00', true);
    publish({ ...fields, publication_token: '10000000000000000002' }, account);
    expectEquity('100.00', false);
  });

  it.each([
    { description: 'detached', detach: true, warm: true },
    { description: 'never read', detach: false, warm: false },
    { description: 'prepared', detach: false, warm: true },
  ])('checks quote age on a delayed read of a $description footer source', async ({ detach, warm }) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const account = publish({ currency: 'USD', currency_digits: 2, balance: 100, equity: 100, floating_pnl: 0,
      used_margin: 10, free_margin: 90, margin_level: 1000 }, null);
    const source = createLiveAccountMetrics(account, positions);
    if (warm) expect(source.getSnapshot().equity).toBe(100);
    if (detach) source.subscribe(noop)();
    setLiveQuote({ symbol: 'EURUSD', bid: 1.1003, ask: 1.1004, timestamp: performance.timeOrigin + performance.now() });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(source.getSnapshot().equity).toBe(100);
    expect(source.stale.equity()).toBe(true);
  });

  it('discards a prepared footer projection when its quote is invalidated before the read', () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const account = publish({ currency: 'USD', currency_digits: 2, balance: 100, equity: 100, floating_pnl: 0,
      used_margin: 10, free_margin: 90, margin_level: 1000 }, null);
    const source = createLiveAccountMetrics(account, positions);
    expect(source.getSnapshot().equity).toBe(100);
    setLiveQuote({ symbol: 'EURUSD', bid: 1.1003, ask: 1.1004, timestamp: performance.timeOrigin + performance.now() });
    vi.advanceTimersByTime(100);
    invalidateLiveQuote('EURUSD');
    expect(source.getSnapshot().equity).toBe(100);
  });

  it('holds server equity when a quote expires before its queued frame callback runs', ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    let flush: FrameRequestCallback | undefined;
    const animationFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      flush = callback;
      return 1;
    });
    onTestFinished(() => animationFrame.mockRestore());
    const account = publish({ currency: 'USD', currency_digits: 2, balance: 100, equity: 100, floating_pnl: 0,
      used_margin: 10, free_margin: 90, margin_level: 1000 }, null);
    const source = createLiveAccountMetrics(account, positions);
    expect(source.getSnapshot().equity).toBe(100);
    vi.advanceTimersByTime(16);
    const frameTime = performance.now();
    setLiveQuote({ symbol: 'EURUSD', bid: 1.1003, ask: 1.1004,
      timestamp: performance.timeOrigin + frameTime - 29_990 });
    vi.advanceTimersByTime(30);
    expect(flush).toBeDefined();
    flush?.(frameTime);
    expect(source.getSnapshot().equity).toBe(100);
    expect(source.stale.equity()).toBe(true);
  });

  it('keeps the tester’s first partial frame blank and shows its server equity before repricing', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    localStorage.clear();
    const frame = { currency: 'USD', currency_digits: 2, balance: 100000, credit: 50, used_margin: 4200 };
    const rows = [
      { ...position, margin: 36807 },
      { ...position, id: 2, side: 'SELL', openPrice: 1.1002, currentPrice: 1.1002, margin: 36807 },
    ] satisfies typeof positions;
    let account = publish({ ...frame, publication_token: '10000000000000000001' }, null);
    const { container, getByTestId } = render(<DockMetrics rows={rows} />);
    const trade = within(container.querySelector<HTMLElement>('.rtx-trade-footer')!);
    const exposure = within(container.querySelector<HTMLElement>('.rtx-exposure-account-bar')!);
    const expectFigures = (equity: string, free: string, level: string) => {
      for (const [name, value] of [['Equity', equity], ['Free margin', free], ['Level', level]]) {
        expect(trade.getByText(name).nextElementSibling?.textContent).toBe(value);
        expect(exposure.getByText(name + ':').nextElementSibling?.textContent).toBe(value);
      }
    };
    expectFigures('—', '—', '—');
    expect(trade.getByText('Margin').nextElementSibling?.textContent).toBe('4200.00');
    expect(exposure.getByText('Margin:').nextElementSibling?.textContent).toBe('4200.00');
    expect(getByTestId('exposure-cash-leg-unavailable')).toBeInTheDocument();

    account = publish({ ...frame, equity: 98765, floating_pnl: 0, free_margin: 94567, margin_level: 2351.55,
      publication_token: '10000000000000000002' }, account);
    expectFigures('98765.00', '94567.00', '2351.55%');
    await act(async () => {
      setLiveQuote({ symbol: 'EURUSD', bid: 1.1001, ask: 1.1002, timestamp: performance.timeOrigin + performance.now() });
      await vi.advanceTimersByTimeAsync(100);
    });
    expectFigures('98775.00', '94575.00', '2351.79%');
    expect(container.querySelector<HTMLTableRowElement>('.rtx-exposure-table tbody tr')?.cells[3]?.textContent).toBe('94575.00');

    publish({ ...frame, used_margin: 0, equity: 98775, floating_pnl: 10, free_margin: 98775,
      margin_level: 500, publication_token: '10000000000000000003' }, account);
    expectFigures('98775.00', '98775.00', '—');
    expect(trade.getByText('Margin').nextElementSibling?.textContent).toBe('0.00');
    expect(exposure.getByText('Margin:').nextElementSibling?.textContent).toBe('0.00');
  });

});
