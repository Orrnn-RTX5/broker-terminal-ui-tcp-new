import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const streamHarness = vi.hoisted(() => ({
  activeOrders: 0,
  token: '',
  accountLogin: 200001,
}));

vi.mock('../config/backendTarget.js', () => ({ isDesktopBackendTarget: () => true }));
vi.mock('./binaryTcpOrderClient', () => ({
  getActiveBinaryTcpOrderCount: () => streamHarness.activeOrders,
  getBinaryTcpOrderActiveDurationMs: () => 0,
  onBinaryTcpOrdersIdle: () => undefined,
  prewarmBinaryOrderSocket: () => undefined,
  syncBinaryOrderAuthToken: () => undefined,
}));
vi.mock('./brokerSession', () => ({
  getAccessToken: () => streamHarness.token,
  getAccountLogin: () => streamHarness.accountLogin,
  onSessionChange: () => () => undefined,
}));

import {
  BINARY_TICK_RECORD_SIZE,
  FRAME_BINARY_TICK_BATCH,
  FRAME_BINARY_TRADE_EVENT,
  WORKSPACE_SYNC_EVENT_KIND,
  binaryTcpMarketStream,
  decodeBinaryTradeEvent,
  decodeWorkspaceSyncEvent,
  onWorkspaceSyncEvent,
  type DecodedBinaryTradeEvent,
  type DecodedWorkspaceSyncEvent,
} from './binaryTcpMarketStream';
import { useDealingStore } from '../store/useDealingStore';
import {
  DEALING_KIND_OPEN,
  MT_RET_REQUEST_PLACED,
  WIRE_DEALING_STATUS_IN_DEALING,
  WIRE_SIDE_BUY,
  encodeTradeEventKind7Envelope,
} from './dealing/binaryDealingCodec';
import { installDealingMarketStreamBridge } from './dealing/dealingMarketStreamBridge';
import {
  DEALING_WIRE_TRADE_EVENT_KIND,
  registerDealingTradeEventHook,
} from './dealing/dealingRuntimeHooks';

const encoder = new TextEncoder();

const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

const fakeJwt = (login: number) =>
  `${b64url({ alg: 'none' })}.${b64url({ account_login: login, exp: 4_102_444_800 })}.sig`;

function wrapFrame(frameType: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.byteLength);
  const view = new DataView(out.buffer);
  out[0] = frameType;
  out[1] = 0;
  view.setUint16(2, payload.byteLength, true);
  out.set(payload, 4);
  return out;
}

function encodeEnvelopeBytes(
  eventKind: number,
  channel: string,
  dataBytes: Uint8Array,
  login = 200001,
  timestampMs = 1_795_000_000_123,
): Uint8Array {
  const chBytes = encoder.encode(channel);
  const out = new Uint8Array(22 + chBytes.byteLength + dataBytes.byteLength);
  const view = new DataView(out.buffer);
  out[0] = 1;
  out[1] = eventKind;
  view.setBigInt64(2, BigInt(login), true);
  view.setBigInt64(10, BigInt(timestampMs), true);
  view.setUint16(18, chBytes.byteLength, true);
  out.set(chBytes, 20);
  view.setUint16(20 + chBytes.byteLength, dataBytes.byteLength, true);
  out.set(dataBytes, 22 + chBytes.byteLength);
  return out;
}

function encodeJsonEvent(
  eventKind: number,
  channel: string,
  payload: unknown,
  login = 200001,
  timestampMs = 1_795_000_000_123,
): Uint8Array {
  return encodeEnvelopeBytes(
    eventKind,
    channel,
    encoder.encode(JSON.stringify(payload)),
    login,
    timestampMs,
  );
}

function buildTickFrame(symbol: string, bid: number, ask: number): Uint8Array {
  const payload = new Uint8Array(2 + BINARY_TICK_RECORD_SIZE);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 1, true);
  for (let i = 0; i < symbol.length && i < 16; i++) {
    payload[2 + i] = symbol.charCodeAt(i);
  }
  view.setBigUint64(2 + 16, 1_795_000_000_000n, true);
  view.setFloat64(2 + 24, bid, true);
  view.setFloat64(2 + 32, ask, true);
  view.setBigUint64(2 + 40, 1n, true);
  return wrapFrame(FRAME_BINARY_TICK_BATCH, payload);
}

type StreamInternals = {
  consumeChunk(chunk: Uint8Array): void;
  decodeTradeEventFrame(buf: Uint8Array, offset: number, len: number): void;
  flushDeferredNotifications(): void;
  setConnected(connected: boolean): void;
  hasConsumers(): boolean;
  accumLen: number;
  boundAccountKey: string | null;
  inFlightAccountKey: string | null;
  deferredTradeEvents: DecodedBinaryTradeEvent[];
};

const internals = binaryTcpMarketStream as unknown as StreamInternals;

describe('binaryTcpMarketStream EventKind = 8 (WORKSPACE_SYNC_EVENT_KIND)', () => {
  let restoreDealingBridge: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_795_000_000_000);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
    useDealingStore.getState().reset();
    restoreDealingBridge = installDealingMarketStreamBridge();
    streamHarness.activeOrders = 0;
    streamHarness.accountLogin = 200001;
    streamHarness.token = fakeJwt(200001);
    internals.accumLen = 0;
    internals.boundAccountKey = '200001:test-token';
    internals.inFlightAccountKey = null;
  });

  afterEach(() => {
    streamHarness.activeOrders = 0;
    internals.flushDeferredNotifications();
    binaryTcpMarketStream.forceReconnect();
    internals.setConnected(false);
    internals.accumLen = 0;
    internals.boundAccountKey = null;
    internals.inFlightAccountKey = null;
    restoreDealingBridge?.();
    restoreDealingBridge = null;
    useDealingStore.getState().reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('decodes EventKind=8 JSON payload + metadata and keeps EventKind=7 and 1..6 separated', () => {
    const syncPayload = {
      rev: 42,
      entity_type: 'indicator',
      entity_id: 'ind-uuid-1',
      op: 'upsert',
      origin_client_id: 'mobile-ios-1',
      data: { symbol: 'EURUSD', timeframe: 'H1', builtin_id: 'ema', inputs_json: { length: 21 } },
    };
    const kind8 = encodeJsonEvent(
      WORKSPACE_SYNC_EVENT_KIND,
      'rtx5.workspace.demo-broker.200001',
      syncPayload,
      200001,
      1_795_000_000_456,
    );

    // Slice with non-zero byteOffset to verify view offset safety.
    const padded = new Uint8Array(kind8.byteLength + 7);
    padded.set(kind8, 5);
    const viewSlice = padded.subarray(5, 5 + kind8.byteLength);

    const decodedSync = decodeWorkspaceSyncEvent(viewSlice);
    expect(decodedSync).toEqual({
      eventKind: 8,
      accountLogin: 200001,
      timestampMs: 1_795_000_000_456,
      channel: 'rtx5.workspace.demo-broker.200001',
      payload: syncPayload,
      rawText: JSON.stringify(syncPayload),
    });

    // EventKind = 8 must NOT be decoded as a trade event.
    expect(decodeBinaryTradeEvent(viewSlice)).toBeNull();

    // EventKind = 7 dealing envelope must still return null from both JSON decoders.
    const kind7 = encodeTradeEventKind7Envelope(200001, 1_795_000_000_500, 'dealing.200001', {
      status: WIRE_DEALING_STATUS_IN_DEALING,
      kind: DEALING_KIND_OPEN,
      side: WIRE_SIDE_BUY,
      digits: 5,
      retcode: MT_RET_REQUEST_PLACED,
      seq: 1,
      volume: 1,
      price: 1.0845,
      requestId: '11111111-2222-4333-8444-555555555501',
      symbol: 'EURUSD',
      clientOrderId: 'dl-11111111-2222-4333-8444-555555555501',
    });
    expect(decodeBinaryTradeEvent(kind7)).toBeNull();
    expect(decodeWorkspaceSyncEvent(kind7)).toBeNull();

    // Existing EventKinds 1..6 continue decoding cleanly via decodeBinaryTradeEvent and never via decodeWorkspaceSyncEvent.
    for (const kind of [1, 2, 3, 4, 5, 6]) {
      const frame = encodeJsonEvent(kind, `ch${kind}.200001`, { kind, ok: true });
      const tradeDecoded = decodeBinaryTradeEvent(frame);
      expect(tradeDecoded).not.toBeNull();
      expect(tradeDecoded?.eventKind).toBe(kind);
      expect(tradeDecoded?.payload).toEqual({ kind, ok: true });
      expect(decodeWorkspaceSyncEvent(frame)).toBeNull();
    }

    // Invalid version, truncated frames, empty payload, and malformed JSON return null cleanly.
    const wrongVersion = new Uint8Array(kind8);
    wrongVersion[0] = 2;
    expect(decodeWorkspaceSyncEvent(wrongVersion)).toBeNull();
    expect(decodeWorkspaceSyncEvent(kind8.subarray(0, 21))).toBeNull();
    expect(decodeWorkspaceSyncEvent(kind8.subarray(0, kind8.byteLength - 1))).toBeNull();
    expect(
      decodeWorkspaceSyncEvent(encodeEnvelopeBytes(WORKSPACE_SYNC_EVENT_KIND, 'workspace.200001', new Uint8Array(0))),
    ).toBeNull();
    expect(
      decodeWorkspaceSyncEvent(
        encodeEnvelopeBytes(WORKSPACE_SYNC_EVENT_KIND, 'workspace.200001', encoder.encode('{"rev":')),
      ),
    ).toBeNull();
  });

  it('routes EventKind=7 to dealing only (not workspace sync or positions) and EventKind=8 to workspace sync only (not dealing or positions)', () => {
    const reqId = '11111111-2222-4333-8444-555555555502';
    const syncEvents: DecodedWorkspaceSyncEvent[] = [];
    const helperSyncEvents: DecodedWorkspaceSyncEvent[] = [];
    const tradeEvents: DecodedBinaryTradeEvent[] = [];

    const offSync = binaryTcpMarketStream.onWorkspaceSyncEvent((ev) => syncEvents.push(ev));
    const offHelper = onWorkspaceSyncEvent((ev) => helperSyncEvents.push(ev));
    const offTrade = binaryTcpMarketStream.subscribeTradeEvents((ev) => tradeEvents.push(ev));

    try {
      // 1) EventKind = 7 triggers dealing store, NOT workspace sync and NOT tradeEventListeners/positions.
      const kind7Payload = encodeTradeEventKind7Envelope(200001, 1_795_000_001_000, 'dealing.200001', {
        status: WIRE_DEALING_STATUS_IN_DEALING,
        kind: DEALING_KIND_OPEN,
        side: WIRE_SIDE_BUY,
        digits: 5,
        retcode: MT_RET_REQUEST_PLACED,
        seq: 1,
        volume: 0.5,
        price: 1.0912,
        requestId: reqId,
        symbol: 'EURUSD',
        clientOrderId: 'bo-kind7-check',
      });
      internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, kind7Payload));

      expect(useDealingStore.getState().requests[reqId]?.phase).toBe('in_dealing');
      expect(syncEvents).toHaveLength(0);
      expect(helperSyncEvents).toHaveLength(0);
      expect(tradeEvents).toHaveLength(0);

      // 2) EventKind = 8 triggers workspace sync listeners, NOT dealing and NOT tradeEventListeners/positions.
      const syncBody = {
        kind: 'workspace_invalidation',
        rev: 99,
        entity_type: 'algo',
        entity_id: 'bot-uuid-99',
        op: 'status',
      };
      const kind8Payload = encodeJsonEvent(
        WORKSPACE_SYNC_EVENT_KIND,
        'workspace.broker-a.200001',
        syncBody,
        200001,
        1_795_000_002_000,
      );
      internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, kind8Payload));

      expect(syncEvents).toEqual([
        {
          eventKind: 8,
          accountLogin: 200001,
          timestampMs: 1_795_000_002_000,
          channel: 'workspace.broker-a.200001',
          payload: syncBody,
          rawText: JSON.stringify(syncBody),
        },
      ]);
      expect(helperSyncEvents).toEqual(syncEvents);
      expect(tradeEvents).toHaveLength(0);
      expect(Object.keys(useDealingStore.getState().requests)).toEqual([reqId]);
      expect(useDealingStore.getState().requests[reqId]?.seq).toBe(1);

      // 3) EventKind = 1 (positions) still triggers tradeEventListeners and NOT workspace sync or dealing.
      const kind1Payload = encodeJsonEvent(
        1,
        'positions.200001',
        { type: 'position_opened', data: [{ ticket: 9001, symbol: 'EURUSD' }] },
        200001,
        1_795_000_003_000,
      );
      internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, kind1Payload));

      expect(tradeEvents).toHaveLength(1);
      expect(tradeEvents[0].eventKind).toBe(1);
      expect(tradeEvents[0].channel).toBe('positions.200001');
      expect(syncEvents).toHaveLength(1);
      expect(Object.keys(useDealingStore.getState().requests)).toEqual([reqId]);
    } finally {
      offSync();
      offHelper();
      offTrade();
    }
  });

  it('never invokes the dealing hook for EventKind=8 and still invokes it for EventKind=7', () => {
    const dealingHookSpy = vi.fn();
    const unregSpy = registerDealingTradeEventHook(dealingHookSpy);
    const syncEvents: DecodedWorkspaceSyncEvent[] = [];
    const offSync = binaryTcpMarketStream.onWorkspaceSyncEvent((ev) => syncEvents.push(ev));

    try {
      expect(DEALING_WIRE_TRADE_EVENT_KIND).toBe(7);

      const kind8 = encodeJsonEvent(WORKSPACE_SYNC_EVENT_KIND, 'workspace.200001', { op: 'delete', rev: 7 });
      internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, kind8));
      expect(dealingHookSpy).not.toHaveBeenCalled();
      expect(syncEvents).toHaveLength(1);

      const kind7 = encodeTradeEventKind7Envelope(200001, 1_795_000_004_000, 'dealing.200001', {
        status: WIRE_DEALING_STATUS_IN_DEALING,
        kind: DEALING_KIND_OPEN,
        side: WIRE_SIDE_BUY,
        digits: 5,
        retcode: MT_RET_REQUEST_PLACED,
        seq: 1,
        volume: 0.1,
        price: 1.08,
        requestId: '11111111-2222-4333-8444-555555555503',
        symbol: 'EURUSD',
        clientOrderId: 'bo-hook-spy',
      });
      internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, kind7));
      expect(dealingHookSpy).toHaveBeenCalledTimes(1);
      expect(syncEvents).toHaveLength(1);
    } finally {
      offSync();
      unregSpy();
      restoreDealingBridge = installDealingMarketStreamBridge();
    }
  });

  it('delivers EventKind=8 immediately without tradeEventListeners, during in-flight binary orders, and without 25ms trade deduplication', () => {
    const syncEvents: DecodedWorkspaceSyncEvent[] = [];
    const offSync = binaryTcpMarketStream.onWorkspaceSyncEvent((ev) => syncEvents.push(ev));

    try {
      // No tradeEventListeners registered AND binary order in flight.
      streamHarness.activeOrders = 1;
      const first = encodeJsonEvent(WORKSPACE_SYNC_EVENT_KIND, 'workspace.200001', { rev: 10, op: 'upsert' });
      const secondSamePayload = encodeJsonEvent(WORKSPACE_SYNC_EVENT_KIND, 'workspace.200001', { rev: 10, op: 'upsert' });
      const third = encodeJsonEvent(WORKSPACE_SYNC_EVENT_KIND, 'workspace.200001', { rev: 11, op: 'delete' });

      internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, first));
      internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, secondSamePayload));
      internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, third));

      expect(syncEvents).toHaveLength(3);
      expect(syncEvents.map((ev) => (ev.payload as { rev: number }).rev)).toEqual([10, 10, 11]);
      expect(internals.deferredTradeEvents).toHaveLength(0);
    } finally {
      offSync();
    }
  });

  it('survives split chunks and malformed Kind 8 frames without disrupting ticks, Kind 7 dealing, or Kind 1..6 positions', () => {
    const syncEvents: DecodedWorkspaceSyncEvent[] = [];
    const throwingListener = vi.fn(() => {
      throw new Error('listener boom');
    });
    const ticks: string[] = [];
    const trades: number[] = [];

    const offThrow = binaryTcpMarketStream.onWorkspaceSyncEvent(throwingListener);
    const offSync = binaryTcpMarketStream.onWorkspaceSyncEvent((ev) => syncEvents.push(ev));
    const offTick = binaryTcpMarketStream.onTick((tick) => ticks.push(tick.symbol));
    const offTrade = binaryTcpMarketStream.subscribeTradeEvents((ev) => trades.push(ev.eventKind));

    try {
      const validKind8Frame = wrapFrame(
        FRAME_BINARY_TRADE_EVENT,
        encodeJsonEvent(WORKSPACE_SYNC_EVENT_KIND, 'workspace.200001', { rev: 55, entity_type: 'script' }),
      );
      const badKind8Frame = wrapFrame(
        FRAME_BINARY_TRADE_EVENT,
        encodeEnvelopeBytes(WORKSPACE_SYNC_EVENT_KIND, 'workspace.200001', encoder.encode('{broken-json')),
      );
      const tickFrame = buildTickFrame('XAUUSD', 2640.1, 2640.4);
      const kind1Frame = wrapFrame(
        FRAME_BINARY_TRADE_EVENT,
        encodeJsonEvent(1, 'positions.200001', { type: 'position_update', data: [] }),
      );
      const kind7Frame = wrapFrame(
        FRAME_BINARY_TRADE_EVENT,
        encodeTradeEventKind7Envelope(200001, 1_795_000_005_000, 'dealing.200001', {
          status: WIRE_DEALING_STATUS_IN_DEALING,
          kind: DEALING_KIND_OPEN,
          side: WIRE_SIDE_BUY,
          digits: 5,
          retcode: MT_RET_REQUEST_PLACED,
          seq: 1,
          volume: 0.2,
          price: 1.084,
          requestId: '11111111-2222-4333-8444-555555555504',
          symbol: 'EURUSD',
          clientOrderId: 'bo-split-chunk',
        }),
      );

      // Split validKind8Frame across two TCP chunks, followed by malformed Kind 8 + tick + Kind 7 + Kind 1.
      const splitAt = 11;
      internals.consumeChunk(validKind8Frame.subarray(0, splitAt));
      expect(syncEvents).toHaveLength(0);

      const secondChunk = new Uint8Array(
        (validKind8Frame.byteLength - splitAt)
        + badKind8Frame.byteLength
        + tickFrame.byteLength
        + kind7Frame.byteLength
        + kind1Frame.byteLength,
      );
      let cursor = 0;
      secondChunk.set(validKind8Frame.subarray(splitAt), cursor);
      cursor += validKind8Frame.byteLength - splitAt;
      secondChunk.set(badKind8Frame, cursor);
      cursor += badKind8Frame.byteLength;
      secondChunk.set(tickFrame, cursor);
      cursor += tickFrame.byteLength;
      secondChunk.set(kind7Frame, cursor);
      cursor += kind7Frame.byteLength;
      secondChunk.set(kind1Frame, cursor);

      expect(() => internals.consumeChunk(secondChunk)).not.toThrow();
      expect(throwingListener).toHaveBeenCalledTimes(1);
      expect(syncEvents).toHaveLength(1);
      expect(syncEvents[0].payload).toEqual({ rev: 55, entity_type: 'script' });
      expect(ticks).toEqual(['XAUUSD']);
      expect(trades).toEqual([1]);
      expect(useDealingStore.getState().requests['11111111-2222-4333-8444-555555555504']?.phase).toBe('in_dealing');
    } finally {
      offThrow();
      offSync();
      offTick();
      offTrade();
    }
  });

  it('tracks workspace sync listeners in hasConsumers(), supports unsubscribe, and does not leak Kind 8 to positions when no sync listener is attached', () => {
    const tradeEvents: DecodedBinaryTradeEvent[] = [];
    const offTrade = binaryTcpMarketStream.subscribeTradeEvents((ev) => tradeEvents.push(ev));

    // Attach & detach workspace sync listener and verify consumer accounting.
    const syncEvents: DecodedWorkspaceSyncEvent[] = [];
    const offSync = binaryTcpMarketStream.onWorkspaceSyncEvent((ev) => syncEvents.push(ev));
    expect(internals.hasConsumers()).toBe(true);

    offSync();
    // Now only offTrade is active; Kind 8 arriving must be ignored safely without hitting tradeEvents.
    const kind8 = encodeJsonEvent(WORKSPACE_SYNC_EVENT_KIND, 'workspace.200001', { rev: 77 });
    internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, kind8));
    expect(syncEvents).toHaveLength(0);
    expect(tradeEvents).toHaveLength(0);

    offTrade();
    expect(internals.hasConsumers()).toBe(false);

    // Subscribing only onWorkspaceSyncEvent marks hasConsumers() true even without any other listeners.
    const offOnlySync = binaryTcpMarketStream.onWorkspaceSyncEvent((ev) => syncEvents.push(ev));
    expect(internals.hasConsumers()).toBe(true);
    internals.consumeChunk(wrapFrame(FRAME_BINARY_TRADE_EVENT, kind8));
    expect(syncEvents).toHaveLength(1);

    offOnlySync();
    expect(internals.hasConsumers()).toBe(false);
  });

  it('triggers 0x3B account subscription sync when first workspace sync listener attaches to an already-connected stream', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    internals.boundAccountKey = null;
    internals.inFlightAccountKey = null;
    internals.setConnected(true);

    const offSync = binaryTcpMarketStream.onWorkspaceSyncEvent(() => undefined);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledWith(
        '/__rtx5_binary_account_sub',
        expect.objectContaining({ method: 'POST' }),
      );
    } finally {
      offSync();
    }
  });
});
