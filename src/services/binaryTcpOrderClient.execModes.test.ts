// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BINARY_ORDER_ACTION_PLACE_MARKET,
  BINARY_ORDER_EXTRA_TAG_PRICE_DEVIATION,
  BINARY_ORDER_FLAG_HAS_EXTRAS,
  BINARY_ORDER_FLAG_HAS_PRICE,
  BINARY_ORDER_PRICE_DEVIATION_MAX_POINTS,
  REQ_HEADER_SIZE,
  encodeBinaryOrderExtrasTlv,
  encodeBinaryOrderReq,
  encodeBinaryOrderWsModeAFrame,
  encodeBinaryOrderWsModeBFrame,
} from './binaryTcpOrderClient';
import { decodeReqExtrasBlock, WIRE_EXTRA_TAG_PRICE_DEVIATION } from './dealing/binaryDealingCodec';

const FIXED_UUID = '123e4567-e89b-42d3-a456-426614174000';
const FIXED_TOKEN = 'tok-exec-modes';
const FIXED_TOKEN_LEN = new TextEncoder().encode(FIXED_TOKEN).byteLength;
const FIXED_REQ_ID = 77;

function extractExtrasSlice(
  frame: Uint8Array,
  kind: 'http' | 'wsA' | 'wsB',
): { flags: number; price: number; hasExtras: boolean; hasPrice: boolean; extrasBlock: Uint8Array | null } {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const headerBase = kind === 'http' ? 0 : 4;
  const flags = view.getUint16(headerBase + 4, true);
  const price = view.getFloat64(headerBase + 32, true);
  const hasExtras = (flags & BINARY_ORDER_FLAG_HAS_EXTRAS) !== 0;
  const hasPrice = (flags & BINARY_ORDER_FLAG_HAS_PRICE) !== 0;
  const extrasOffset = kind === 'http'
    ? REQ_HEADER_SIZE + 2 + FIXED_TOKEN_LEN
    : kind === 'wsA'
      ? 4 + REQ_HEADER_SIZE
      : 4 + REQ_HEADER_SIZE + 2 + FIXED_TOKEN_LEN;

  if (frame.byteLength <= extrasOffset) {
    return { flags, price, hasExtras, hasPrice, extrasBlock: null };
  }
  return {
    flags,
    price,
    hasExtras,
    hasPrice,
    extrasBlock: frame.subarray(extrasOffset),
  };
}

describe('binaryTcpOrderClient TLV 0x13 (priceDeviation) & Instant market price', () => {
  it('encodes TLV 0x13 (uint64 LE, 8 bytes) for deviation 0, 5, and 1_000_000 across HTTP, WS Mode A, and WS Mode B', () => {
    for (const dev of [0, 5, 25, BINARY_ORDER_PRICE_DEVIATION_MAX_POINTS] as const) {
      const directTlv = encodeBinaryOrderExtrasTlv(
        undefined,
        undefined,
        FIXED_UUID,
        BINARY_ORDER_ACTION_PLACE_MARKET,
        undefined,
        undefined,
        undefined,
        dev,
      );
      expect(directTlv.byteLength).toBe(10);
      expect(directTlv[0]).toBe(BINARY_ORDER_EXTRA_TAG_PRICE_DEVIATION);
      expect(directTlv[0]).toBe(WIRE_EXTRA_TAG_PRICE_DEVIATION);
      expect(directTlv[1]).toBe(8);
      expect(new DataView(directTlv.buffer, directTlv.byteOffset, directTlv.byteLength).getBigUint64(2, true)).toBe(BigInt(dev));

      const params = {
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 1001,
        symbol: 'EURUSD',
        side: 'BUY' as const,
        volume: 0.1,
        price: 1.0852,
        priceDeviation: dev,
        clientOrderId: FIXED_UUID,
        authToken: FIXED_TOKEN,
      };

      const frames = {
        http: encodeBinaryOrderReq(params).packet,
        wsA: encodeBinaryOrderWsModeAFrame(FIXED_REQ_ID, params),
        wsB: encodeBinaryOrderWsModeBFrame(FIXED_REQ_ID, params),
      };

      for (const kind of ['http', 'wsA', 'wsB'] as const) {
        const parsed = extractExtrasSlice(frames[kind], kind);
        expect(parsed.hasPrice).toBe(true);
        expect(parsed.price).toBeCloseTo(1.0852, 8);
        expect(parsed.hasExtras).toBe(true);
        expect(parsed.extrasBlock).not.toBeNull();
        const decoded = decodeReqExtrasBlock(parsed.extrasBlock!);
        expect(decoded.extras.hasPriceDeviation).toBe(true);
        expect(decoded.extras.priceDeviation).toBe(dev);
      }
    }
  });

  it('supports deviation alias on BinaryTcpOrderParams and clears HAS_EXTRAS/HAS_PRICE when omitted', () => {
    const withAlias = encodeBinaryOrderReq({
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 1001,
      symbol: 'EURUSD',
      side: 'SELL',
      volume: 0.2,
      price: 1.085,
      deviation: 12,
      clientOrderId: FIXED_UUID,
      authToken: FIXED_TOKEN,
    }).packet;
    const parsedAlias = extractExtrasSlice(withAlias, 'http');
    expect(parsedAlias.hasPrice).toBe(true);
    expect(parsedAlias.hasExtras).toBe(true);
    expect(decodeReqExtrasBlock(parsedAlias.extrasBlock!).extras.priceDeviation).toBe(12);

    const bare = encodeBinaryOrderReq({
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 1001,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
      clientOrderId: FIXED_UUID,
      authToken: FIXED_TOKEN,
    }).packet;
    const parsedBare = extractExtrasSlice(bare, 'http');
    expect(parsedBare.hasPrice).toBe(false);
    expect(parsedBare.hasExtras).toBe(false);
    expect(parsedBare.extrasBlock).toBeNull();
  });

  it.each([-1, 1.5, Number.NaN, BINARY_ORDER_PRICE_DEVIATION_MAX_POINTS + 1])(
    'rejects invalid priceDeviation %s fail-closed',
    (badDeviation) => {
      expect(() =>
        encodeBinaryOrderReq({
          action: BINARY_ORDER_ACTION_PLACE_MARKET,
          accountLogin: 1001,
          symbol: 'EURUSD',
          side: 'BUY',
          volume: 0.1,
          price: 1.0852,
          priceDeviation: badDeviation,
          clientOrderId: FIXED_UUID,
          authToken: FIXED_TOKEN,
        }),
      ).toThrow();
    },
  );

  it('rejects negative price on PLACE_MARKET fail-closed', () => {
    expect(() =>
      encodeBinaryOrderReq({
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 1001,
        symbol: 'EURUSD',
        side: 'BUY',
        volume: 0.1,
        price: -1.0852,
        clientOrderId: FIXED_UUID,
        authToken: FIXED_TOKEN,
      }),
    ).toThrow(/non-negative/i);
  });
});

describe('api.ts placeMarketOrder deviation/price forwarding & requestQuote/confirmRequestQuote', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  beforeEach(() => {
    vi.resetModules();
  });

  it('forwards positive price and priceDeviation (including 0) from ordersApi.placeMarketOrder to sendBinaryTcpOrder', async () => {
    const sendBinaryTcpOrderMock = vi.fn().mockResolvedValue({
      version: 1,
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      status: 200,
      ok: true,
      execMicros: 120,
      orderTicket: 101,
      positionTicket: 202,
      dealTicket: 303,
      fillPrice: 1.0852,
      volume: 0.1,
      profit: 0,
      commission: 0,
      sl: 0,
      tp: 0,
      symbol: 'EURUSD',
      clientOrderId: FIXED_UUID,
      errorCode: '',
      message: '',
    });

    vi.doMock('./binaryTcpOrderClient', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./binaryTcpOrderClient')>();
      return {
        ...actual,
        isBinaryTcpOrderEnabled: () => true,
        sendBinaryTcpOrder: sendBinaryTcpOrderMock,
      };
    });

    const { ordersApi } = await import('./api');
    await ordersApi.placeMarketOrder({
      login: 1001,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
      price: 1.0852,
      deviation: 0,
    });

    expect(sendBinaryTcpOrderMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 1001,
        symbol: 'EURUSD',
        price: 1.0852,
        priceDeviation: 0,
      }),
    );
    const callFlags = sendBinaryTcpOrderMock.mock.calls[0][0].flags;
    expect((callFlags & BINARY_ORDER_FLAG_HAS_PRICE) !== 0).toBe(true);
    expect((callFlags & BINARY_ORDER_FLAG_HAS_EXTRAS) !== 0).toBe(true);
  });

  it('posts /orders/request-quote and /orders/request-quote/{id}/confirm under API_V2_BASE_URL', async () => {
    const postMock = vi.fn()
      .mockResolvedValueOnce({
        request_id: 'rq-abc-123',
        state: 'TA_PRICE',
        bid: 1.0850,
        ask: 1.0852,
        price: 1.0852,
        re_timeout_ms: 5000,
        created_at_ms: 1_700_000_000_000,
        priced_at_ms: 1_700_000_000_001,
        expires_at_ms: 1_700_000_005_001,
      })
      .mockResolvedValueOnce({
        status: 'EXECUTED',
        order_ticket: 501,
        position_ticket: 601,
        deal_ticket: 701,
        fill_price: 1.0852,
        request_id: 'rq-abc-123',
      });

    vi.doMock('../api/client', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../api/client')>();
      return {
        ...actual,
        getAuthToken: () => 'jwt-req',
        apiClient: {
          ...actual.apiClient,
          post: postMock,
        },
      };
    });

    const { API_V2_BASE_URL } = await import('../config/api');
    const { ordersApi, ordersV2Api } = await import('./api');

    expect(ordersV2Api.requestQuote).toBe(ordersApi.requestQuote);
    expect(ordersV2Api.confirmRequestQuote).toBe(ordersApi.confirmRequestQuote);

    const quote = await ordersApi.requestQuote({
      account_login: 1001,
      symbol: 'EURUSD',
      side: 'buy',
      volume: 0.25,
      sl: 1.08,
      tp: 1.09,
      fill_policy: 'Fill or Kill',
      fill_policy_code: 1,
      comment: 'rq-test',
    });

    expect(quote.request_id).toBe('rq-abc-123');
    expect(postMock).toHaveBeenNthCalledWith(
      1,
      '/orders/request-quote',
      expect.objectContaining({
        account_login: 1001,
        symbol: 'EURUSD',
        side: 'buy',
        volume: 0.25,
        sl: 1.08,
        tp: 1.09,
        fill_policy: 'FOK',
        fill_policy_code: 1,
        comment: 'rq-test',
      }),
      expect.objectContaining({
        baseUrl: API_V2_BASE_URL,
      }),
    );

    const confirmed = await ordersApi.confirmRequestQuote('rq-abc/123', {
      account_login: 1001,
    });
    expect(confirmed.state).toBe('EXECUTED');
    expect(confirmed.position_ticket).toBe(601);
    expect(postMock).toHaveBeenNthCalledWith(
      2,
      '/orders/request-quote/rq-abc%2F123/confirm',
      expect.objectContaining({
        request_id: 'rq-abc/123',
        account_login: 1001,
      }),
      expect.objectContaining({
        baseUrl: API_V2_BASE_URL,
      }),
    );
  });
});
