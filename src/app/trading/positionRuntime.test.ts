import { describe, expect, it } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { buildTradeOverlayCloseSnapshots, normalizePositions } from './positionRuntime';

describe('normalizePositions', () => {
  it('normalizes broker aliases without inventing a ticket', () => {
    const positions = normalizePositions({
      positions: [
        { symbol: 'IGNORED', price_open: 1.1 },
        {
          position_ticket: '73',
          symbol: 'EURUSD.r',
          side: 'short',
          volume_lots: '0.25',
          price_open: '1.0842',
          price_current: '1.0837',
          price_sl: '1.09',
          price_tp: '1.08',
          unrealized_pl: '12.5',
          time_create: 1_700_000_000,
        },
      ],
    });

    expect(positions).toHaveLength(1);
    expect(positions[0]).toMatchObject({
      id: 73,
      symbol: 'EURUSD.r',
      side: 'SELL',
      volume: 0.25,
      openPrice: 1.0842,
      currentPrice: 1.0837,
      sl: 1.09,
      tp: 1.08,
      unrealizedPnL: 12.5,
      hasBackendProfit: true,
      hasBackendCurrentPrice: true,
    });
  });

  it('preserves explicit backend-unavailable state', () => {
    const [position] = normalizePositions([{
      ticket: 9,
      symbol: 'BTCUSD',
      side: 'buy',
      volume: 0.1,
      open_price: 50_000,
      current_price: 50_100,
      profit: 10,
      pnl_available: false,
      open_time: '2026-09-01T10:00:00Z',
    }]);

    expect(position.hasBackendProfit).toBe(false);
    expect(position.hasBackendCurrentPrice).toBe(false);
    expect(position.pnl_available).toBe(false);
  });

  it('falls back to chartEntryPrice when price_open and open_price are zero on an immediate fill', () => {
    const [position] = normalizePositions([{
      ticket: 88,
      symbol: 'XAUUSD',
      side: 'buy',
      volume: 0.01,
      price_open: 0,
      open_price: 0,
      chartEntryPrice: 2650.45,
      chartEntryTime: '2026-10-27T07:30:00.000Z',
    }]);

    expect(position.openPrice).toBe(2650.45);
    expect(position.open_price).toBe(2650.45);
    expect(position.price_open).toBe(2650.45);
    expect(position.chartEntryPrice).toBe(2650.45);
    expect(position.chartEntryTime).toBe('2026-10-27T07:30:00.000Z');
  });

  it('preserves backend per-position margin and margin_available flags', () => {
    const [position] = normalizePositions([{
      ticket: 91,
      symbol: 'XAUUSD',
      side: 'buy',
      volume: 0.01,
      price_open: 3901.3,
      price_current: 3907.07,
      profit: 5.77,
      margin: 39.01,
      margin_available: true,
    }]);

    expect(position.margin).toBe(39.01);
    expect(position.used_margin).toBe(39.01);
    expect(position.margin_available).toBe(true);
    expect(position.hasBackendMargin).toBe(true);
  });

  it('prioritizes position_ticket/position_id over order ticket when normalizing fill records', () => {
    const [position] = normalizePositions([{
      ticket: 90001,
      order_ticket: 90001,
      position_ticket: 26018427,
      symbol: 'ETHUSD',
      side: 'sell',
      volume: 0.01,
      price_open: 1650.76,
      time_create: '2026-11-28T07:25:26.000Z',
      chartEntryTime: '2026-11-30T17:07:05.000Z',
    }]);

    expect(position.id).toBe(26018427);
    expect(position.openPrice).toBe(1650.76);
    expect(position.openTime).toBe('2026-11-28T07:25:26.000Z');
    expect(position.chartEntryTime).toBe('2026-11-30T17:07:05.000Z');
  });

  it('builds close snapshots from authoritative broker openPrice/openTime rather than pre-fill click metadata', () => {
    const prevTicks = useAppStore.getState().ticks;
    useAppStore.setState({
      ticks: {
        ETHUSD: { symbol: 'ETHUSD', bid: 1641.02, ask: 1643.02, timestamp: Date.now() },
      } as never,
    });
    try {
      const [position] = normalizePositions([{
        position_ticket: 26018427,
        symbol: 'ETHUSD',
        side: 'sell',
        volume: 0.01,
        price_open: 1650.76,
        price_current: 1643.02,
        profit: 0.08,
        time_create: '2026-11-28T07:25:26.000Z',
        chartEntryPrice: 1649.5,
        chartEntryTime: '2026-11-30T17:07:05.000Z',
      }]);

      const snapshots = buildTradeOverlayCloseSnapshots([position]);
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]).toMatchObject({
        ticketId: 26018427,
        symbol: 'ETHUSD',
        side: 'SELL',
        entryPrice: 1650.76,
        entryTime: '2026-11-28T07:25:26.000Z',
        exitPrice: 1643.02,
      });
    } finally {
      useAppStore.setState({ ticks: prevTicks });
    }
  });
});
