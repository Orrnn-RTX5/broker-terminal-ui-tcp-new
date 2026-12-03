import { describe, expect, it } from 'vitest';
import {
  isTradeSubscriptionControlFrame,
  normalizeBinaryTradeEventChannel,
  normalizeTradeChannelName,
} from './tradeStreamMessage';

describe('trade history stream admission', () => {
  it.each([
    { type: 'subscribed', channel: 'orders.200001' },
    { type: 'unsubscribed', channel: 'deals.200001' },
    { action: 'subscribed', channel: 'deals.200001' },
    { type: ' SUBSCRIBED ', channel: 'orders.200001', data: null },
  ])('does not invalidate history for a bare subscription confirmation: %j', frame => {
    expect(isTradeSubscriptionControlFrame(frame)).toBe(true);
  });

  it.each([
    { type: 'snapshot', channel: 'orders.200001', data: [] },
    { type: 'channel_message', channel: 'deals.200001', data: { deals: [] } },
    { type: 'update', channel: 'orders.200001', order: { ticket: 12 } },
    { type: 'deal_created', channel: 'deals.200001', deal: { ticket: 34 } },
    { type: 'broker_specific_change', channel: 'orders.200001' },
    { channel: 'deals.200001' },
    { type: 'subscribed', channel: 'orders.200001', data: { orders: [] } },
    { type: 'subscribed', channel: 'deals.200001', payload: [] },
    { action: 'subscribed', channel: 'deals.200001', deals: [] },
    { type: 'update', action: 'subscribed', channel: 'orders.200001' },
  ])('preserves snapshots, changes, unknown events and attached initial data: %j', frame => {
    expect(isTradeSubscriptionControlFrame(frame)).toBe(false);
  });
});

describe('binary trade event channel normalization', () => {
  it.each([
    ['rtx5.pending_orders.200036', 0, 'orders.200036'],
    ['pending_orders.200036', 0, 'orders.200036'],
    ['pending_order.200036', 0, 'orders.200036'],
    ['order.200036', 0, 'orders.200036'],
    ['rtx5.orders.200036', 0, 'orders.200036'],
    ['accounts.200036', 0, 'account.200036'],
    ['rtx5.accounts.200036', 0, 'account.200036'],
    ['rtx5.account.200036', 0, 'account.200036'],
    ['rtx5.positions.200036', 0, 'positions.200036'],
    ['position.200036', 0, 'positions.200036'],
    ['rtx5.metrics.200036', 0, 'metrics.200036'],
    ['metric.200036', 0, 'metrics.200036'],
    ['rtx5.deals.200036', 0, 'deals.200036'],
    ['deal.200036', 0, 'deals.200036'],
    ['rtx5.state.200036', 0, 'state.200036'],
    ['rtx5.state.trivanta-markets.200036', 0, 'state.200036'],
    ['trades.200036', 0, 'state.200036'],
    ['trade.200036', 0, 'state.200036'],
    ['rtx5.pending_orders', 200036, 'orders.200036'],
    ['ticks.EURUSD.r', 0, 'ticks.EURUSD.r'],
    ['rtx5.quotes.EURUSD', 0, 'quotes.EURUSD'],
  ])('normalizes %s (fallback login %d) to %s', (rawChannel, login, expected) => {
    expect(normalizeTradeChannelName(rawChannel, login)).toBe(expected);
    expect(normalizeBinaryTradeEventChannel({ channel: rawChannel, accountLogin: login, eventKind: 0 })).toBe(expected);
  });

  it('falls back to eventKind prefix when channel is empty', () => {
    expect(normalizeBinaryTradeEventChannel({ channel: '', accountLogin: 200036, eventKind: 2 })).toBe('orders.200036');
    expect(normalizeBinaryTradeEventChannel({ channel: '', accountLogin: 200036, eventKind: 3 })).toBe('account.200036');
    expect(normalizeBinaryTradeEventChannel({ channel: '', accountLogin: 200036, eventKind: 6 })).toBe('state.200036');
  });
});
