import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetBinaryOrderWsForTests,
  BINARY_ORDER_ACTION_CANCEL_PENDING,
  BINARY_ORDER_ACTION_CLOSE_POSITION,
  BINARY_ORDER_ACTION_MODIFY_PENDING,
  BINARY_ORDER_ACTION_MODIFY_POSITION,
  BINARY_ORDER_ACTION_PLACE_MARKET,
  BINARY_ORDER_ACTION_PLACE_PENDING,
  BINARY_ORDER_CODEC_VERSION,
  BINARY_ORDER_ENDPOINT,
  BINARY_ORDER_EXPIRY_TYPE_GTC,
  BINARY_ORDER_EXTRA_TAG_COMMENT,
  BINARY_ORDER_EXTRA_TAG_EXPIRY_TYPE,
  BINARY_ORDER_EXTRA_TAG_MAGIC,
  BINARY_ORDER_EXTRA_TAG_TRAILING_STEP,
  BINARY_ORDER_EXTRA_TAG_TRAILING_STOP,
  BINARY_ORDER_FLAG_CLEAR_TRAILING,
  BINARY_ORDER_FLAG_HAS_EXPIRATION,
  BINARY_ORDER_FLAG_HAS_EXTRAS,
  BINARY_ORDER_FLAG_HAS_TRAILING,
  BINARY_ORDER_SUBTYPE_BUY_LIMIT,
  BINARY_ORDER_WS_ENDPOINT,
  encodeBinaryOrderReq,
  encodeBinaryOrderWsModeAFrame,
  encodeBinaryOrderWsModeBFrame,
  ensureBinaryOrderWebSocket,
  getActiveBinaryTcpOrderCount,
  REQ_HEADER_SIZE,
  RESP_HEADER_SIZE,
  sendBinaryTcpOrder,
  syncBinaryOrderAuthToken,
  WS_FAST_ORDER_FRAME_SIZE,
} from '../binaryTcpOrderClient';

const sessionMock = vi.hoisted(() => ({
  token: 'test-jwt-token',
  listener: null as null | ((reason: 'token_rotation' | 'login' | 'logout' | 'broker_url_change' | 'account_change') => void),
}));

vi.mock('../../config/backendTarget.js', () => ({
  isDesktopBackendTarget: () => true,
}));

vi.mock('../brokerSession', () => ({
  getAccessToken: () => sessionMock.token,
  onSessionChange: (cb: (reason: 'token_rotation' | 'login' | 'logout' | 'broker_url_change' | 'account_change') => void) => {
    sessionMock.listener = cb;
    return () => {
      if (sessionMock.listener === cb) sessionMock.listener = null;
    };
  },
}));

type RuntimeConfigGlobal = typeof globalThis & {
  __RTX5_RUNTIME_CONFIG__?: Record<string, unknown>;
};

function buildMockBinaryOrderRespBuffer(overrides?: {
  action?: number;
  status?: number;
  orderTicket?: number;
  positionTicket?: number;
  dealTicket?: number;
  fillPrice?: number;
  volume?: number;
}): ArrayBuffer {
  const buf = new ArrayBuffer(RESP_HEADER_SIZE);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  bytes[0] = BINARY_ORDER_CODEC_VERSION;
  bytes[1] = overrides?.action ?? BINARY_ORDER_ACTION_PLACE_MARKET;
  view.setUint16(2, overrides?.status ?? 200, true);
  view.setUint32(4, 350, true); // execMicros
  view.setBigInt64(8, BigInt(overrides?.orderTicket ?? 5001), true);
  view.setBigInt64(16, BigInt(overrides?.positionTicket ?? 7001), true);
  view.setBigInt64(24, BigInt(overrides?.dealTicket ?? 9001), true);
  view.setFloat64(32, overrides?.fillPrice ?? 1.12345, true);
  view.setFloat64(40, overrides?.volume ?? 0.1, true);
  return buf;
}

describe('binaryTcpOrderClient fast-endpoint fallback & HTTP retry', () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __resetBinaryOrderWsForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    __resetBinaryOrderWsForTests();
    vi.useRealTimers();
    globalThis.WebSocket = originalWebSocket;
    globalThis.fetch = originalFetch;
    delete (globalThis as RuntimeConfigGlobal).__RTX5_RUNTIME_CONFIG__;
  });

  it('switches immediately (0ms) to fixed-host WS endpoint when fast-port WS closes', () => {
    const createdUrls: string[] = [];
    const sockets: MockWebSocket[] = [];

    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readonly url: string;
      readyState = MockWebSocket.CONNECTING;
      binaryType = 'blob';
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      constructor(url: string) {
        this.url = url;
        createdUrls.push(url);
        sockets.push(this);
      }

      send = vi.fn();
      close = vi.fn(() => {
        this.readyState = MockWebSocket.CLOSED;
      });
    }

    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    (globalThis as RuntimeConfigGlobal).__RTX5_RUNTIME_CONFIG__ = {
      BINARY_ORDER_WS_URL: 'ws://127.0.0.1:18404/__rtx5_binary_order_ws',
    };

    const firstSocket = ensureBinaryOrderWebSocket();
    expect(firstSocket).not.toBeNull();
    expect(createdUrls).toEqual(['ws://127.0.0.1:18404/__rtx5_binary_order_ws']);

    // Simulate fast-port WS failing/closing
    sockets[0].readyState = MockWebSocket.CLOSED;
    sockets[0].onclose?.();

    // 0ms first reconnect delay should immediately open the fixed-host WS endpoint
    vi.advanceTimersByTime(0);

    expect(createdUrls.length).toBe(2);
    expect(createdUrls[1]).toContain(BINARY_ORDER_WS_ENDPOINT);
    expect(createdUrls[1]).not.toContain('18404');
  });

  it('rejects a retried order carrying the previous native broker token before any transport send', async () => {
    const readGeneration = vi.fn(() => '12345678901234567890');
    vi.stubGlobal('__RTX5_RUNTIME_CONFIG__', {
      BROKER_ID: 'selected-broker',
      TCP_SERVER_ADDR: '127.0.0.1:8111',
      get TCP_ROUTE_GENERATION() { return readGeneration(); },
    });
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    readGeneration.mockClear();
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;

    try {
      await expect(sendBinaryTcpOrder({
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 5058375,
        symbol: 'EURUSD',
        side: 'BUY',
        volume: 0.1,
        authToken: 'previous-broker-token',
      })).rejects.toMatchObject({ code: 'BROKER_MISMATCH', retryable: false });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(readGeneration).not.toHaveBeenCalled();
      expect(getActiveBinaryTcpOrderCount()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    }
  });

  it('retries HTTP order on fixed origin BINARY_ORDER_ENDPOINT when fast-port HTTP fetch throws network error', async () => {
    class ClosedWebSocket {
      readyState = 3;
      binaryType = 'arraybuffer';
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(public url: string) {}
      send = vi.fn();
      close = vi.fn();
    }
    globalThis.WebSocket = ClosedWebSocket as unknown as typeof WebSocket;

    (globalThis as RuntimeConfigGlobal).__RTX5_RUNTIME_CONFIG__ = {
      BINARY_ORDER_URL: 'http://127.0.0.1:18404/__rtx5_binary_order',
      BINARY_ORDER_WS_URL: 'ws://127.0.0.1:18404/__rtx5_binary_order_ws',
    };

    const fetchCalls: Array<{ url: string; headers?: HeadersInit }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      fetchCalls.push({ url, headers: init?.headers });
      if (url.includes('18404')) {
        throw new TypeError('Failed to fetch');
      }
      return new Response(buildMockBinaryOrderRespBuffer({ positionTicket: 88001 }), {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
    }) as unknown as typeof fetch;

    const result = await sendBinaryTcpOrder({
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 5058375,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
    });

    expect(result.ok).toBe(true);
    expect(result.positionTicket).toBe(88001);
    expect(fetchCalls.map((call) => call.url)).toEqual([
      'http://127.0.0.1:18404/__rtx5_binary_order',
      BINARY_ORDER_ENDPOINT,
    ]);
    expect((fetchCalls[1].headers as Record<string, string>)['X-RTX5-Tab-Id']).toBeTruthy();
  });
});

describe('binaryTcpOrderClient HAS_EXTRAS (0x0400) TLV encoding & validation', () => {
  const FIXED_UUID = '123e4567-e89b-42d3-a456-426614174000';

  it('encodes zero-extras market order as exact 132-byte Mode A, 134+tokenLen Mode B, and 130+tokenLen HTTP with HAS_EXTRAS clear', () => {
    const token = 'jwt-tok';
    const tokenBytes = new TextEncoder().encode(token);

    const modeA = encodeBinaryOrderWsModeAFrame(42, {
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 5058375,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
      clientOrderId: FIXED_UUID,
      authToken: token,
    });
    expect(modeA.byteLength).toBe(WS_FAST_ORDER_FRAME_SIZE); // 132
    const modeAView = new DataView(modeA.buffer, modeA.byteOffset, modeA.byteLength);
    expect(modeAView.getUint32(0, true)).toBe(42);
    expect(modeAView.getUint16(4 + 4, true) & BINARY_ORDER_FLAG_HAS_EXTRAS).toBe(0);

    const modeB = encodeBinaryOrderWsModeBFrame(42, {
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 5058375,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
      clientOrderId: FIXED_UUID,
      authToken: token,
    });
    expect(modeB.byteLength).toBe(4 + REQ_HEADER_SIZE + 2 + tokenBytes.byteLength);
    const modeBView = new DataView(modeB.buffer, modeB.byteOffset, modeB.byteLength);
    expect(modeBView.getUint16(4 + 4, true) & BINARY_ORDER_FLAG_HAS_EXTRAS).toBe(0);
    expect(modeBView.getUint16(4 + REQ_HEADER_SIZE, true)).toBe(tokenBytes.byteLength);

    const { packet: httpPacket, buffer: httpBuf } = encodeBinaryOrderReq({
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 5058375,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
      clientOrderId: FIXED_UUID,
      authToken: token,
    });
    expect(httpPacket.byteLength).toBe(REQ_HEADER_SIZE + 2 + tokenBytes.byteLength);
    const httpView = new DataView(httpBuf);
    expect(httpView.getUint16(4, true) & BINARY_ORDER_FLAG_HAS_EXTRAS).toBe(0);
  });

  it('encodes golden bytes for COMMENT (0x01) and MAGIC (0x02) across WS Mode A, WS Mode B, and HTTP binary body', () => {
    const comment = 'bot-v2'; // 6 UTF-8 bytes: [0x62, 0x6f, 0x74, 0x2d, 0x76, 0x32]
    const magic = 0x0102030405060708n; // int64 LE: [0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01]
    const token = 'tok-xyz';
    const tokenBytes = Array.from(new TextEncoder().encode(token));

    // Expected TLV:
    // Tag 0x01, len 6, 'b','o','t','-','v','2' (8 bytes)
    // Tag 0x02, len 8, 8-byte int64 LE (10 bytes)
    // Total extrasLen = 18 (0x12, 0x00)
    const expectedExtrasBlock = [
      18, 0, // u16 LE extrasLen = 18
      BINARY_ORDER_EXTRA_TAG_COMMENT, 6, 0x62, 0x6f, 0x74, 0x2d, 0x76, 0x32,
      BINARY_ORDER_EXTRA_TAG_MAGIC, 8, 0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01,
    ];

    // 1. WS Mode A: [u32 reqId][128 header][u16 LE extrasLen][TLV] (extras at byte 132)
    const modeA = encodeBinaryOrderWsModeAFrame(7, {
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 1001,
      symbol: 'XAUUSD',
      side: 'BUY',
      volume: 0.5,
      comment,
      magic,
      clientOrderId: FIXED_UUID,
      authToken: token,
    });
    expect(modeA.byteLength).toBe(132 + expectedExtrasBlock.length);
    const modeAView = new DataView(modeA.buffer, modeA.byteOffset, modeA.byteLength);
    expect(modeAView.getUint32(0, true)).toBe(7);
    expect(modeAView.getUint16(4 + 4, true) & BINARY_ORDER_FLAG_HAS_EXTRAS).toBe(BINARY_ORDER_FLAG_HAS_EXTRAS);
    expect(Array.from(modeA.subarray(132))).toEqual(expectedExtrasBlock);

    // 2. WS Mode B: [u32 reqId][128 header][u16 LE tokenLen][token][u16 LE extrasLen][TLV]
    const modeB = encodeBinaryOrderWsModeBFrame(7, {
      action: BINARY_ORDER_ACTION_PLACE_PENDING,
      accountLogin: 1001,
      symbol: 'XAUUSD',
      side: 'BUY',
      orderSubType: BINARY_ORDER_SUBTYPE_BUY_LIMIT,
      price: 2300.5,
      volume: 0.5,
      comment,
      magic,
      clientOrderId: FIXED_UUID,
      authToken: token,
    });
    const modeBTokenOffset = 4 + REQ_HEADER_SIZE;
    const modeBExtrasOffset = modeBTokenOffset + 2 + tokenBytes.length;
    expect(modeB.byteLength).toBe(modeBExtrasOffset + expectedExtrasBlock.length);
    const modeBView = new DataView(modeB.buffer, modeB.byteOffset, modeB.byteLength);
    expect(modeBView.getUint16(4 + 4, true) & BINARY_ORDER_FLAG_HAS_EXTRAS).toBe(BINARY_ORDER_FLAG_HAS_EXTRAS);
    expect(modeBView.getUint16(modeBTokenOffset, true)).toBe(tokenBytes.length);
    expect(Array.from(modeB.subarray(modeBTokenOffset + 2, modeBExtrasOffset))).toEqual(tokenBytes);
    expect(Array.from(modeB.subarray(modeBExtrasOffset))).toEqual(expectedExtrasBlock);

    // 3. HTTP binary body: [128 header][u16 LE tokenLen][token][u16 LE extrasLen][TLV]
    const { packet: httpBytes, buffer: httpBuf } = encodeBinaryOrderReq({
      action: BINARY_ORDER_ACTION_MODIFY_PENDING,
      accountLogin: 1001,
      ticket: 889900,
      price: 2305.0,
      comment,
      magic,
      clientOrderId: FIXED_UUID,
      authToken: token,
    });
    const httpTokenOffset = REQ_HEADER_SIZE;
    const httpExtrasOffset = httpTokenOffset + 2 + tokenBytes.length;
    expect(httpBytes.byteLength).toBe(httpExtrasOffset + expectedExtrasBlock.length);
    const httpView = new DataView(httpBuf);
    expect(httpView.getUint16(4, true) & BINARY_ORDER_FLAG_HAS_EXTRAS).toBe(BINARY_ORDER_FLAG_HAS_EXTRAS);
    expect(httpView.getUint16(httpTokenOffset, true)).toBe(tokenBytes.length);
    expect(Array.from(httpBytes.subarray(httpTokenOffset + 2, httpExtrasOffset))).toEqual(tokenBytes);
    expect(Array.from(httpBytes.subarray(httpExtrasOffset))).toEqual(expectedExtrasBlock);
  });

  it('omits empty/whitespace comment and zero magic and clears HAS_EXTRAS when both are empty', () => {
    const modeA = encodeBinaryOrderWsModeAFrame(1, {
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 1001,
      symbol: 'EURUSD',
      side: 'SELL',
      volume: 1,
      comment: '   ',
      magic: 0,
      clientOrderId: FIXED_UUID,
    });
    expect(modeA.byteLength).toBe(132);
    const view = new DataView(modeA.buffer, modeA.byteOffset, modeA.byteLength);
    expect(view.getUint16(4 + 4, true) & BINARY_ORDER_FLAG_HAS_EXTRAS).toBe(0);
  });

  it('ignores extras for close, modify-position, and cancel actions', () => {
    for (const actionParams of [
      { action: BINARY_ORDER_ACTION_CLOSE_POSITION, ticket: 101, volume: 0 },
      { action: BINARY_ORDER_ACTION_MODIFY_POSITION, ticket: 101, sl: 1.1 },
      { action: BINARY_ORDER_ACTION_CANCEL_PENDING, ticket: 101 },
    ] as const) {
      const frame = encodeBinaryOrderWsModeAFrame(5, {
        ...actionParams,
        accountLogin: 1001,
        comment: 'ignored-comment',
        magic: 12345,
        clientOrderId: FIXED_UUID,
      });
      expect(frame.byteLength).toBe(132);
      const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
      expect(view.getUint16(4 + 4, true) & BINARY_ORDER_FLAG_HAS_EXTRAS).toBe(0);
    }
  });

  it('validates comment UTF-8 byte length <= 64 and rejects NUL bytes without silent truncation', () => {
    // Exact 64 ASCII bytes -> valid
    const exact64 = 'a'.repeat(64);
    const validFrame = encodeBinaryOrderWsModeAFrame(1, {
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 1001,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
      comment: exact64,
      clientOrderId: FIXED_UUID,
    });
    expect(validFrame.byteLength).toBe(132 + 2 + 2 + 64);

    // 65 ASCII bytes -> throws COMMENT_TOO_LONG
    expect(() =>
      encodeBinaryOrderWsModeAFrame(1, {
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 1001,
        symbol: 'EURUSD',
        side: 'BUY',
        volume: 0.1,
        comment: 'a'.repeat(65),
        clientOrderId: FIXED_UUID,
      }),
    ).toThrow(/64 UTF-8 bytes/);

    // 22 Euro signs ('€') = 22 UTF-16 chars, 66 UTF-8 bytes -> throws COMMENT_TOO_LONG
    expect(() =>
      encodeBinaryOrderWsModeAFrame(1, {
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 1001,
        symbol: 'EURUSD',
        side: 'BUY',
        volume: 0.1,
        comment: '€'.repeat(22),
        clientOrderId: FIXED_UUID,
      }),
    ).toThrow(/64 UTF-8 bytes/);

    // NUL byte inside comment -> throws INVALID_COMMENT
    expect(() =>
      encodeBinaryOrderWsModeAFrame(1, {
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 1001,
        symbol: 'EURUSD',
        side: 'BUY',
        volume: 0.1,
        comment: 'abc\0def',
        clientOrderId: FIXED_UUID,
      }),
    ).toThrow(/NUL/);
  });

  it('encodes TRAILING_STOP (0x03) and TRAILING_STEP (0x04) TLV tags for market, pending, modify-position, and modify-pending', () => {
    // 1. Modify Position set trailingStop=55, trailingStep=10 -> flags HAS_TRAILING | HAS_EXTRAS
    const modSet = encodeBinaryOrderWsModeAFrame(9, {
      action: BINARY_ORDER_ACTION_MODIFY_POSITION,
      accountLogin: 1001,
      ticket: 77001,
      trailingStop: 55,
      trailingStep: 10,
      clientOrderId: FIXED_UUID,
    });
    const expectedTrailingBlock = [
      12, 0, // u16 LE extrasLen = 12 (2 * 6 bytes)
      BINARY_ORDER_EXTRA_TAG_TRAILING_STOP, 4, 55, 0, 0, 0,
      BINARY_ORDER_EXTRA_TAG_TRAILING_STEP, 4, 10, 0, 0, 0,
    ];
    expect(modSet.byteLength).toBe(132 + expectedTrailingBlock.length);
    const modSetView = new DataView(modSet.buffer, modSet.byteOffset, modSet.byteLength);
    const modSetFlags = modSetView.getUint16(4 + 4, true);
    expect(modSetFlags & BINARY_ORDER_FLAG_HAS_TRAILING).toBe(BINARY_ORDER_FLAG_HAS_TRAILING);
    expect(modSetFlags & BINARY_ORDER_FLAG_HAS_EXTRAS).toBe(BINARY_ORDER_FLAG_HAS_EXTRAS);
    expect(Array.from(modSet.subarray(132))).toEqual(expectedTrailingBlock);

    // 2. Modify Position clear trailingStop=0 -> flags CLEAR_TRAILING | HAS_EXTRAS and TLV 0x03=0
    const modClear = encodeBinaryOrderWsModeAFrame(10, {
      action: BINARY_ORDER_ACTION_MODIFY_POSITION,
      accountLogin: 1001,
      ticket: 77001,
      trailingStop: 0,
      clientOrderId: FIXED_UUID,
    });
    const modClearView = new DataView(modClear.buffer, modClear.byteOffset, modClear.byteLength);
    const modClearFlags = modClearView.getUint16(4 + 4, true);
    expect(modClearFlags & BINARY_ORDER_FLAG_CLEAR_TRAILING).toBe(BINARY_ORDER_FLAG_CLEAR_TRAILING);
    expect(modClearFlags & BINARY_ORDER_FLAG_HAS_TRAILING).toBe(0);
    expect(Array.from(modClear.subarray(132))).toEqual([
      6, 0,
      BINARY_ORDER_EXTRA_TAG_TRAILING_STOP, 4, 0, 0, 0, 0,
    ]);

    // 3. Reject conflicting HAS_TRAILING | CLEAR_TRAILING
    expect(() =>
      encodeBinaryOrderWsModeAFrame(11, {
        action: BINARY_ORDER_ACTION_MODIFY_POSITION,
        accountLogin: 1001,
        ticket: 77001,
        flags: BINARY_ORDER_FLAG_HAS_TRAILING | BINARY_ORDER_FLAG_CLEAR_TRAILING,
        clientOrderId: FIXED_UUID,
      }),
    ).toThrow(/HAS_TRAILING and CLEAR_TRAILING/);

    // 4. Reject trailingStep > 0 without trailingStop > 0
    expect(() =>
      encodeBinaryOrderWsModeAFrame(12, {
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 1001,
        symbol: 'EURUSD',
        side: 'BUY',
        volume: 0.1,
        trailingStep: 10,
        clientOrderId: FIXED_UUID,
      }),
    ).toThrow(/trailing_step requires trailing_stop > 0/);
  });
});

describe('binaryTcpOrderClient AUTH_TOKEN_REQUIRED retry settles and releases the active-order slot', () => {
  const originalWebSocket = globalThis.WebSocket;

  class RetryMockWebSocket {
    static readonly OPEN = 1;
    static instances: RetryMockWebSocket[] = [];
    readyState = 1;
    binaryType = 'blob';
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    send = vi.fn();
    close = vi.fn();
    constructor(public url: string) { RetryMockWebSocket.instances.push(this); }
  }

  const authRequiredReply = (reqId: number): ArrayBuffer => {
    const code = new TextEncoder().encode('AUTH_TOKEN_REQUIRED');
    const header = new Uint8Array(buildMockBinaryOrderRespBuffer({ status: 401 }));
    const frame = new Uint8Array(4 + RESP_HEADER_SIZE + 2 + code.length + 2);
    const view = new DataView(frame.buffer);
    view.setUint32(0, reqId, true);
    frame.set(header, 4);
    view.setUint16(4 + RESP_HEADER_SIZE, code.length, true);
    frame.set(code, 4 + RESP_HEADER_SIZE + 2);
    view.setUint16(4 + RESP_HEADER_SIZE + 2 + code.length, 0, true);
    return frame.buffer;
  };

  const sendAndRetry = (extra: { timeoutMs?: number; signal?: AbortSignal }) => {
    const socket = ensureBinaryOrderWebSocket() as unknown as RetryMockWebSocket;
    socket.readyState = 1;
    const outcome = sendBinaryTcpOrder({
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 5058375,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
      ...extra,
    }).then(() => null, (err: unknown) => err as { code?: string } | null);
    expect(getActiveBinaryTcpOrderCount()).toBe(1);
    const firstFrame = socket.send.mock.calls[0][0] as Uint8Array;
    const firstReqId = new DataView(firstFrame.buffer, firstFrame.byteOffset).getUint32(0, true);
    // Server says the token was not bound yet: the client retries under a NEW request id.
    socket.onmessage?.({ data: authRequiredReply(firstReqId) });
    const retryFrame = socket.send.mock.calls[1][0] as Uint8Array;
    const retryReqId = new DataView(retryFrame.buffer, retryFrame.byteOffset).getUint32(0, true);
    expect(retryReqId).not.toBe(firstReqId);
    // The retry reply is lost: still in flight.
    expect(getActiveBinaryTcpOrderCount()).toBe(1);
    return outcome;
  };

  beforeEach(() => {
    __resetBinaryOrderWsForTests();
    RetryMockWebSocket.instances = [];
    vi.useFakeTimers();
    globalThis.WebSocket = RetryMockWebSocket as unknown as typeof WebSocket;
    (globalThis as RuntimeConfigGlobal).__RTX5_RUNTIME_CONFIG__ = {
      BINARY_ORDER_WS_URL: 'ws://127.0.0.1:18404/__rtx5_binary_order_ws',
    };
  });

  afterEach(() => {
    __resetBinaryOrderWsForTests();
    vi.useRealTimers();
    globalThis.WebSocket = originalWebSocket;
    delete (globalThis as RuntimeConfigGlobal).__RTX5_RUNTIME_CONFIG__;
  });

  it('times out by the CURRENT request id, rejects, and frees the slot when the retry reply is lost', async () => {
    const outcome = sendAndRetry({ timeoutMs: 1000 });
    vi.advanceTimersByTime(1001);
    const err = await outcome;
    expect(err?.code).toBe('GATEWAY_TIMEOUT');
    expect(getActiveBinaryTcpOrderCount()).toBe(0);
  });

  it('aborts by the CURRENT request id, rejects, and frees the slot when the retry reply is lost', async () => {
    const controller = new AbortController();
    const outcome = sendAndRetry({ timeoutMs: 60_000, signal: controller.signal });
    controller.abort();
    const err = await outcome;
    expect(err?.code).toBe('REQUEST_ABORTED');
    expect(getActiveBinaryTcpOrderCount()).toBe(0);
  });
});

describe('binaryTcpOrderClient session reset on logout, account_change, and broker_url_change', () => {
  const originalWebSocket = globalThis.WebSocket;

  class SessionMockWebSocket {
    static readonly OPEN = 1;
    static instances: SessionMockWebSocket[] = [];
    readyState = 1;
    binaryType = 'arraybuffer';
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    send = vi.fn();
    close = vi.fn(() => {
      this.readyState = 3;
    });
    constructor(public url: string) {
      SessionMockWebSocket.instances.push(this);
    }
  }

  beforeEach(() => {
    sessionMock.token = 'test-jwt-token';
    __resetBinaryOrderWsForTests();
    SessionMockWebSocket.instances = [];
    globalThis.WebSocket = SessionMockWebSocket as unknown as typeof WebSocket;
    (globalThis as RuntimeConfigGlobal).__RTX5_RUNTIME_CONFIG__ = {
      BINARY_ORDER_WS_URL: 'ws://127.0.0.1:18404/__rtx5_binary_order_ws',
    };
    window.dispatchEvent(new Event('auth:token-updated'));
  });

  afterEach(() => {
    sessionMock.token = 'test-jwt-token';
    __resetBinaryOrderWsForTests();
    globalThis.WebSocket = originalWebSocket;
    delete (globalThis as RuntimeConfigGlobal).__RTX5_RUNTIME_CONFIG__;
    window.dispatchEvent(new Event('auth:token-updated'));
  });

  it('closes the WS, fails in-flight orders, and does not reopen while logged out', async () => {
    const sock = ensureBinaryOrderWebSocket() as unknown as SessionMockWebSocket;
    sock.onopen?.();
    const pendingOrder = sendBinaryTcpOrder({
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 5058375,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
    });
    expect(getActiveBinaryTcpOrderCount()).toBe(1);

    sessionMock.token = '';
    sessionMock.listener?.('logout');

    await expect(pendingOrder).rejects.toMatchObject({
      status: 503,
      code: 'BINARY_TRANSPORT_UNREACHABLE',
    });
    expect(sock.close).toHaveBeenCalled();
    expect(getActiveBinaryTcpOrderCount()).toBe(0);

    // Explicit empty sync while logged out must not open a new socket
    const countBefore = SessionMockWebSocket.instances.length;
    syncBinaryOrderAuthToken('');
    expect(SessionMockWebSocket.instances.length).toBe(countBefore);
  });

  it('fails in-flight orders and prewarms a fresh WS on account_change and broker_url_change', async () => {
    const firstSock = ensureBinaryOrderWebSocket() as unknown as SessionMockWebSocket;
    firstSock.onopen?.();
    const pending = sendBinaryTcpOrder({
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 5058375,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
    });

    sessionMock.token = 'account-b-token';
    sessionMock.listener?.('account_change');

    await expect(pending).rejects.toMatchObject({
      status: 503,
      code: 'BINARY_TRANSPORT_UNREACHABLE',
    });
    expect(firstSock.close).toHaveBeenCalled();
    expect(SessionMockWebSocket.instances.length).toBe(2);

    const secondSock = SessionMockWebSocket.instances[1];
    secondSock.onopen?.();
    const pendingBrokerSwitch = sendBinaryTcpOrder({
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin: 5058376,
      symbol: 'EURUSD',
      side: 'BUY',
      volume: 0.1,
    });

    sessionMock.token = 'broker-b-token';
    sessionMock.listener?.('broker_url_change');

    await expect(pendingBrokerSwitch).rejects.toMatchObject({
      status: 503,
      code: 'BINARY_TRANSPORT_UNREACHABLE',
    });
    expect(secondSock.close).toHaveBeenCalled();
    expect(SessionMockWebSocket.instances.length).toBe(3);
  });

  it('preserves HAS_EXPIRATION, expiration=0n, and expiryType TLV 0x19 for MODIFY_PENDING clear-to-GTC (BUG-0147)', async () => {
    // 1. Default build (VITE_BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED OFF): HAS_EXPIRATION + expiration=0n preserved.
    const reqPacket = encodeBinaryOrderReq({
      action: BINARY_ORDER_ACTION_MODIFY_PENDING,
      accountLogin: 5058375,
      ticket: 7340514,
      price: 1.15,
      expiration: 0,
      expiryType: BINARY_ORDER_EXPIRY_TYPE_GTC,
      flags: BINARY_ORDER_FLAG_HAS_EXPIRATION,
      clientOrderId: '550e8400-e29b-41d4-a716-446655440147',
      authToken: 'test-token',
    });
    const reqView = new DataView(reqPacket.buffer, reqPacket.byteOffset, reqPacket.byteLength);
    const reqFlags = reqView.getUint16(4, true);
    expect((reqFlags & BINARY_ORDER_FLAG_HAS_EXPIRATION) !== 0).toBe(true);
    expect((reqFlags & BINARY_ORDER_FLAG_HAS_EXTRAS) !== 0).toBe(false);
    expect(reqView.getBigInt64(64, true)).toBe(0n);

    // Price-only modify without expiry inputs must NOT set HAS_EXPIRATION
    const priceOnlyReq = encodeBinaryOrderReq({
      action: BINARY_ORDER_ACTION_MODIFY_PENDING,
      accountLogin: 5058375,
      ticket: 7340514,
      price: 1.16,
      clientOrderId: '550e8400-e29b-41d4-a716-446655440149',
      authToken: 'test-token',
    });
    const priceOnlyView = new DataView(priceOnlyReq.buffer, priceOnlyReq.byteOffset, priceOnlyReq.byteLength);
    expect((priceOnlyView.getUint16(4, true) & BINARY_ORDER_FLAG_HAS_EXPIRATION) === 0).toBe(true);

    // 2. With VITE_BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED ON: HAS_EXPIRATION, HAS_EXTRAS, expiration=0n, and TLV 0x19=0 are all emitted.
    vi.stubEnv('VITE_BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED', '1');
    vi.resetModules();
    try {
      const enabledClient = await import('../binaryTcpOrderClient');
      const wsFrame = enabledClient.encodeBinaryOrderWsModeAFrame(42, {
        action: BINARY_ORDER_ACTION_MODIFY_PENDING,
        accountLogin: 5058375,
        ticket: 7340514,
        price: 1.15,
        expiration: 0,
        expiryType: BINARY_ORDER_EXPIRY_TYPE_GTC,
        flags: BINARY_ORDER_FLAG_HAS_EXPIRATION,
        clientOrderId: '550e8400-e29b-41d4-a716-446655440148',
      });
      const wsView = new DataView(wsFrame.buffer, wsFrame.byteOffset, wsFrame.byteLength);
      const wsFlags = wsView.getUint16(8, true); // 4B reqId + offset 4 flags
      expect((wsFlags & BINARY_ORDER_FLAG_HAS_EXPIRATION) !== 0).toBe(true);
      expect((wsFlags & BINARY_ORDER_FLAG_HAS_EXTRAS) !== 0).toBe(true);
      expect(wsView.getBigInt64(68, true)).toBe(0n);
      expect(Array.from(wsFrame.subarray(WS_FAST_ORDER_FRAME_SIZE))).toEqual([
        3, 0,
        BINARY_ORDER_EXTRA_TAG_EXPIRY_TYPE, 1, BINARY_ORDER_EXPIRY_TYPE_GTC,
      ]);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
