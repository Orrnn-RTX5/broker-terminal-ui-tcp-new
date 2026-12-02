import { describe, expect, it } from 'vitest';
import { formatOrderError } from './orderError';
import { ApiError } from '../api/client';
import { OrderCommandTerminalError } from '../services/orderCommandLifecycle';
import { useAppStore } from '../store/useAppStore';

describe('formatOrderError', () => {
  it('preserves an async command backend code and message verbatim', () => {
    expect(formatOrderError({
      preserveBackendOrderError: true,
      code: 'SOURCE_MISMATCH',
      backendMessage: 'Execution source does not match quote source.',
    })).toBe('SOURCE_MISMATCH: Execution source does not match quote source.');
  });

  it('shows the busy message for a structured 429 POST rejection carrying TOO_MANY_ORDERS', () => {
    expect(formatOrderError(new ApiError(429, 'Too many orders are already in flight for this account', {
      error: 'TOO_MANY_ORDERS',
      message: 'Too many orders are already in flight for this account',
    }))).toBe('Account busy — previous orders are still processing. Please retry.');
  });

  it('shows the busy message for the trade WebSocket rejection shape (no HTTP status)', () => {
    const wsRejection = new OrderCommandTerminalError({
      status: 'rejected',
      terminal: true,
      clientOrderId: 'cid-1',
      error: { code: 'TOO_MANY_ORDERS', message: 'Too many orders are already in flight for this account' },
      raw: {},
    }, 'cid-1');
    expect(formatOrderError(wsRejection)).toBe('Account busy — previous orders are still processing. Please retry.');
  });

  it('shows the busy message for an expired WebSocket command carrying TOO_MANY_ORDERS', () => {
    const expired = new OrderCommandTerminalError({
      status: 'expired',
      terminal: true,
      clientOrderId: 'cid-2',
      error: { code: 'TOO_MANY_ORDERS', message: 'busy' },
      raw: {},
    }, 'cid-2');
    expect(formatOrderError(expired)).toBe('Account busy — previous orders are still processing. Please retry.');
  });

  it('keeps other WebSocket rejection codes on their existing copy', () => {
    const invalidVolume = new OrderCommandTerminalError({
      status: 'rejected',
      terminal: true,
      clientOrderId: 'cid-3',
      error: { code: 'INVALID_VOLUME', message: 'Volume below minimum' },
      raw: {},
    }, 'cid-3');
    expect(formatOrderError(invalidVolume)).toBe('INVALID_VOLUME: Volume below minimum');
  });

  it('shows a plain busy message for a 429 TOO_MANY_ORDERS refusal (code under "error")', () => {
    expect(formatOrderError(new ApiError(429, 'Too many orders are already in flight for this account', {
      error: 'TOO_MANY_ORDERS',
      message: 'Too many orders are already in flight for this account',
    }))).toBe('Account busy — previous orders are still processing. Please retry.');
  });

  it('shows the same busy message when the code sits under "code"', () => {
    expect(formatOrderError(new ApiError(429, 'busy', { code: 'TOO_MANY_ORDERS', message: 'busy' })))
      .toBe('Account busy — previous orders are still processing. Please retry.');
  });

  it('shows the busy message for a 429 TOO_MANY_ORDERS carried on a plain error code', () => {
    expect(formatOrderError(Object.assign(new Error('Too many orders'), { status: 429, code: 'TOO_MANY_ORDERS' })))
      .toBe('Account busy — previous orders are still processing. Please retry.');
  });

  it('keeps other 429 codes on their existing copy', () => {
    expect(formatOrderError(new ApiError(429, 'Slow down', { error: 'RATE_LIMITED' })))
      .toBe('Order failed: too many requests. Please slow down and try again.');
    expect(formatOrderError(new ApiError(429, 'Slow down')))
      .toBe('Order failed: too many requests. Please slow down and try again.');
  });

  it('leaves TOO_MANY_ORDERS unchanged on statuses other than 429', () => {
    expect(formatOrderError(new ApiError(400, 'limit', { error: 'TOO_MANY_ORDERS', message: 'limit' })))
      .toBe('TOO_MANY_ORDERS: limit');
    expect(formatOrderError(new ApiError(503, 'limit', { error: 'TOO_MANY_ORDERS' })))
      .toBe('Order failed: the trading server reported an error. Please try again shortly.');
  });

  it('maps a network-level ApiError (status 0) to a connection message', () => {
    const msg = formatOrderError(new ApiError(0, 'fetch failed at http://10.0.0.5:8091/api/orders?token=abc'));
    expect(msg).toBe('Order failed: cannot reach the trading server. Check your connection and try again.');
    expect(msg).not.toContain('10.0.0.5');
    expect(msg).not.toContain('token');
  });

  it('maps auth failures to a re-login message without leaking detail', () => {
    expect(formatOrderError(new ApiError(401, 'Unauthorized / Session Expired')))
      .toBe('Order failed: your session is no longer authorized. Please sign in again.');
    expect(formatOrderError(new ApiError(403, 'Forbidden http://broker/x')))
      .toBe('Order failed: your session is no longer authorized. Please sign in again.');
  });

  it('maps 5xx to a generic server message', () => {
    expect(formatOrderError(new ApiError(503, 'upstream http://103.91.186.142:8091 down')))
      .toBe('Order failed: the trading server reported an error. Please try again shortly.');
  });

  it('surfaces a clean 4xx business message but scrubs URLs/IPs', () => {
    const msg = formatOrderError(new ApiError(400, 'Insufficient margin at https://services.example.com/orders?token=xyz'));
    expect(msg).toContain('Insufficient margin');
    expect(msg).toContain('[server]');
    expect(msg).not.toContain('services.example.com');
    expect(msg).not.toContain('token');
  });

  it('scrubs a bare host:port from a 4xx detail', () => {
    const msg = formatOrderError(new ApiError(409, 'conflict from 103.91.186.142:8091'));
    expect(msg).not.toContain('103.91.186.142');
    expect(msg).toContain('[server]');
  });

  it('handles a plain Error with a fetch failure', () => {
    expect(formatOrderError(new Error('Failed to fetch')))
      .toBe('Order failed: cannot reach the trading server. Check your connection and try again.');
  });

  it('handles a plain Error with a usable, URL-free message', () => {
    expect(formatOrderError(new Error('Volume below minimum')))
      .toBe('Order failed: Volume below minimum');
  });

  it('warns against resubmission when a sent order has an unknown outcome', () => {
    const error = Object.assign(new Error('Timed out while confirming the order status'), {
      code: 'ORDER_STATUS_TIMEOUT',
      orderWasSent: true,
      retryable: false,
    });

    expect(formatOrderError(error)).toBe(
      'Order status unknown: the request was sent, but the server did not confirm the final result. Do not place it again; check open positions and order history.',
    );
  });

  it('handles non-error / empty input gracefully', () => {
    expect(formatOrderError(undefined)).toBe('Order failed: cannot reach the trading server. Check your connection and try again.');
    expect(formatOrderError(null)).toBe('Order failed: cannot reach the trading server. Check your connection and try again.');
    expect(formatOrderError('Order rejected')).toBe('Order failed: Order rejected');
  });

  it('maps trading error codes from API payloads to trader-safe copy', () => {
    expect(formatOrderError(new ApiError(400, 'MARKET_CLOSED', { error: 'MARKET_CLOSED', message: 'MARKET_CLOSED' })))
      .toBe('Order failed: the market is currently closed for this symbol.');
    expect(formatOrderError(new ApiError(400, 'Required: 120.00, Available: 10.00', { error: 'INSUFFICIENT_MARGIN' })))
      .toBe('Order failed: not enough free margin to open this order.');
    expect(formatOrderError(new Error('Missing account login for /api/v2/orders')))
      .toBe('Order failed: no trading account is selected. Please sign in again.');
  });

  it('shows exact reasons for backend down, insufficient balance/margin, and routing failures across Binary TCP and REST rejections', () => {
    // 1. Backend down / Binary TCP server unreachable
    expect(formatOrderError(new Error('Encrypted Binary TCP Server (185.126.217.108:4443) unreachable: dial tcp 185.126.217.108:4443: connectex: No connection could be made')))
      .toBe('Order failed: trading backend server is unreachable. Check that the backend service is running and try again.');
    expect(formatOrderError(new OrderCommandTerminalError({
      status: 'rejected',
      terminal: true,
      clientOrderId: 'cid-tcp-down',
      error: { code: 'BINARY_TCP_UNAVAILABLE', message: 'BINARY_TCP_UNAVAILABLE' },
      raw: {},
    }, 'cid-tcp-down')))
      .toBe('Order failed: trading backend server is unreachable. Check that the backend service is running and try again.');

    // 2. Insufficient balance / margin
    expect(formatOrderError(new OrderCommandTerminalError({
      status: 'rejected',
      terminal: true,
      clientOrderId: 'cid-margin',
      error: { code: 'INSUFFICIENT_MARGIN', message: 'INSUFFICIENT_MARGIN' },
      raw: {},
    }, 'cid-margin')))
      .toBe('Order failed: not enough free margin to open this order.');
    expect(formatOrderError(new OrderCommandTerminalError({
      status: 'rejected',
      terminal: true,
      clientOrderId: 'cid-margin-detail',
      error: { code: 'INSUFFICIENT_MARGIN', message: 'Required: 120.00, Available: 0.00' },
      raw: {},
    }, 'cid-margin-detail')))
      .toBe('Order failed: not enough free margin to open this order (Required: 120.00, Available: 0.00).');
    expect(formatOrderError(new ApiError(400, 'INSUFFICIENT_BALANCE', { code: 'INSUFFICIENT_BALANCE' })))
      .toBe('Order failed: insufficient account balance to place this order.');
    expect(formatOrderError(new ApiError(400, 'ZERO_BALANCE', { code: 'ZERO_BALANCE' })))
      .toBe('Order failed: account balance is zero. Please fund your account before placing an order.');

    // Generic ORDER_REJECTED when account balance is 0
    const prevAccount = useAppStore.getState().account;
    try {
      useAppStore.setState({
        account: {
          unrealizedPL: 0,
          balance: 0,
          equity: 0,
          margin: 0,
          freeMargin: 0,
          marginLevel: 0,
          leverage: 100,
          currency: 'USD',
        },
      });
      expect(formatOrderError(new OrderCommandTerminalError({
        status: 'rejected',
        terminal: true,
        clientOrderId: 'cid-zero-bal',
        error: { code: 'ORDER_REJECTED', message: 'ORDER_REJECTED' },
        raw: {},
      }, 'cid-zero-bal')))
        .toBe('Order failed: insufficient account balance (0.00) to place this order.');
    } finally {
      useAppStore.setState({ account: prevAccount });
    }

    // 3. Routing / execution issues
    expect(formatOrderError(new OrderCommandTerminalError({
      status: 'rejected',
      terminal: true,
      clientOrderId: 'cid-route',
      error: { code: 'ROUTE_NOT_FOUND', message: 'ROUTE_NOT_FOUND' },
      raw: {},
    }, 'cid-route')))
      .toBe('Order failed: order routing failed — no execution route is configured for this symbol.');
    expect(formatOrderError(new ApiError(400, 'ROUTING_ERROR', { code: 'ROUTING_ERROR' })))
      .toBe('Order failed: order routing failed while forwarding the trade to the execution engine.');
    expect(formatOrderError(new Error('No execution route available for XAUUSD')))
      .toBe('Order failed: order routing failed — no execution route is available for this symbol.');
  });

  it('scrubs hostname:port, Bearer tokens, JWTs, query secrets, and stack traces across REST and preserved WS errors', () => {
    const hostMsg = formatOrderError(new ApiError(400, 'Upstream broker-gw.internal:8443/v2/orders?token=secret123 failed'));
    expect(hostMsg).not.toContain('broker-gw.internal');
    expect(hostMsg).not.toContain('8443');
    expect(hostMsg).not.toContain('secret123');
    expect(hostMsg).not.toContain('token');
    expect(hostMsg).toContain('[server]');

    const authLeak = formatOrderError({
      preserveBackendOrderError: true,
      code: 'GATEWAY_ERROR',
      backendMessage: 'Rejected with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.sigXYZ at localhost:18404/__rtx5_binary_order\n    at submit (C:\\Work\\src\\api.ts:42:10)',
    });
    expect(authLeak).not.toContain('eyJhbGciOi');
    expect(authLeak).not.toContain('localhost:18404');
    expect(authLeak).not.toContain('submit');
    expect(authLeak).not.toContain('C:\\Work');
    expect(authLeak).toContain('[redacted]');
    expect(authLeak).toContain('[server]');
  });

  it('maps SESSION_CHANGED, INVALID_FILLING, UNSUPPORTED_FILLING, INVALID_EXPIRY_TYPE, and RETCODE_* codes', () => {
    expect(formatOrderError(Object.assign(new Error('The account session changed'), { status: 401, code: 'SESSION_CHANGED' })))
      .toBe('Order failed: the trading account session changed during the request. Please try again.');
    expect(formatOrderError(new ApiError(400, 'INVALID_FILLING', { code: 'INVALID_FILLING' })))
      .toBe('Order failed: the selected fill policy is not supported for this order or symbol.');
    expect(formatOrderError(new OrderCommandTerminalError({
      status: 'rejected',
      terminal: true,
      clientOrderId: 'cid-fill',
      error: { code: 'UNSUPPORTED_FILLING', message: 'UNSUPPORTED_FILLING' },
      raw: {},
    }, 'cid-fill')))
      .toBe('Order failed: the selected fill policy is not supported for this order or symbol.');
    expect(formatOrderError(new ApiError(400, 'INVALID_EXPIRY_TYPE', { code: 'INVALID_EXPIRY_TYPE' })))
      .toBe('Order failed: the selected order expiration type is invalid for this order.');
    expect(formatOrderError(new ApiError(400, 'RETCODE_INVALID_FILL', { code: 'RETCODE_INVALID_FILL' })))
      .toBe('Order failed: the selected fill policy is not supported for this order or symbol.');
    expect(formatOrderError(new ApiError(400, 'TRADE_RETCODE_NO_MONEY', { code: 'TRADE_RETCODE_NO_MONEY' })))
      .toBe('Order failed: insufficient account balance or free margin to place this order.');
    expect(formatOrderError(new Error('EURUSD: INVALID_FILLING')))
      .toBe('Order failed: the selected fill policy is not supported for this order or symbol.');
  });
});
